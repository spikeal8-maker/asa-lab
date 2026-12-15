import { createServer } from 'node:http';
import { Socket, type AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { nativeTools } from './ai-native-tools.js';
import { workingFileTools } from './ai-working-files.js';
import {
  createLlamaCppFetch,
  discoverLlamaCpp,
  llamaCppPageVision,
  llamaCppWebImageLimit,
  generateLlamaCppText,
  llamaCppPrivateAddress,
  LlamaCppError,
  LlamaCppQueue,
  normalizeLlamaCppBaseUrl,
  parseLlamaCppText,
  streamLlamaCppText,
  type LlamaCppStreamArgs,
} from './ai-llamacpp.js';

const base = 'http://127.0.0.1:8080';
const frame = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\n\n';
const delta = (value: unknown) =>
  frame({ choices: [{ index: 0, delta: value, finish_reason: null }] });
const finish = (reason = 'stop') =>
  frame({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const usage = frame({
  choices: [],
  model: 'fixture:27b',
  usage: { prompt_tokens: 200002, completion_tokens: 5 },
});
function args(
  fetchImpl: typeof fetch,
  extra: Partial<LlamaCppStreamArgs> = {},
): LlamaCppStreamArgs {
  return {
    baseUrl: base,
    model: 'fixture:27b',
    instructions: 'Be helpful.',
    context: [{ role: 'user', content: 'Hi' }],
    signal: new AbortController().signal,
    onDelta: () => undefined,
    fetchImpl,
    ...extra,
  };
}
const completed = (content = 'OK') => ({
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  model: 'fixture:27b',
  usage: { prompt_tokens: 4, completion_tokens: 1 },
});

describe('llama.cpp search answers', () => {
  const toolResults = [
    {
      call: { name: 'web_search' as const, arguments: { query: 'news' } },
      content: '{"sources":[{"pageText":"article"}]}',
    },
  ];
  const markup =
    delta({ content: ' \n<too' }) +
    delta({ content: 'l_call>\n<function=web_search>private</function></tool_call>' });
  const end = finish() + usage + 'data: [DONE]\n\n';

  it('uses the same evidence for one text-only correction without sending XML to the chat', async () => {
    const outputs = [markup, delta({ content: 'Статья прочитана.' })];
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(outputs.shift() + end));
    const onDelta = vi.fn();
    const onInferenceStart = vi.fn();
    const reply = await streamLlamaCppText(
      args(fetchImpl, { toolResults, onDelta, onInferenceStart }),
    );
    expect(reply).toMatchObject({
      text: 'Статья прочитана.',
      stopped: false,
      usage: { inputTokens: 400004, outputTokens: 10 },
    });
    expect(onDelta.mock.calls).toEqual([['Статья прочитана.']]);
    expect(onInferenceStart).toHaveBeenCalledTimes(2);
    const retry = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body));
    expect(retry.tools).toBeUndefined();
    expect(retry.messages.at(-1)).toMatchObject({ role: 'tool', content: toolResults[0]!.content });
    expect(JSON.stringify(retry)).not.toContain('private');
  });
  it('stops after one correction and keeps both usage receipts', async () => {
    const fetchImpl = vi.fn(async () => new Response(markup + end));
    const onDelta = vi.fn();
    await expect(
      streamLlamaCppText(args(fetchImpl, { toolResults, onDelta })),
    ).rejects.toMatchObject({
      code: 'ai_llamacpp_response_empty',
      partialText: '',
      usage: { inputTokens: 400004, outputTokens: 10 },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onDelta).not.toHaveBeenCalled();
  });
  it('does not retry or publish tool syntax from an interrupted stream', async () => {
    const fetchImpl = vi.fn(async () => new Response(markup));
    const onDelta = vi.fn();
    await expect(
      streamLlamaCppText(args(fetchImpl, { toolResults, onDelta })),
    ).rejects.toMatchObject({
      code: 'ai_llamacpp_interrupted',
      partialText: '',
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(onDelta).not.toHaveBeenCalled();
  });
  it('respects output limits and leaves file proposals to the native file loop', async () => {
    const limited = vi.fn(
      async () => new Response(markup + finish('length') + usage + 'data: [DONE]\n\n'),
    );
    await expect(streamLlamaCppText(args(limited, { toolResults }))).rejects.toMatchObject({
      code: 'ai_output_limit',
      partialText: '',
    });
    expect(limited).toHaveBeenCalledOnce();
    const writing = vi.fn(async () => new Response(markup + end));
    await expect(
      streamLlamaCppText(args(writing, { toolResults, tools: workingFileTools() })),
    ).rejects.toMatchObject({
      code: 'ai_tool_call_invalid',
      partialText: '',
    });
    expect(writing).toHaveBeenCalledOnce();
  });
  it('never retries a cancelled answer or exposes its buffered markup', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(new TextEncoder().encode(markup));
            },
            pull(stream) {
              controller.abort();
              stream.close();
            },
          }),
        ),
    );
    const onDelta = vi.fn();
    await expect(
      streamLlamaCppText(args(fetchImpl, { toolResults, signal: controller.signal, onDelta })),
    ).resolves.toMatchObject({ text: '', stopped: true });
    expect(onDelta).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it('keeps ordinary answers, including quoted examples and partial prefix matches', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          delta({ content: '<to' }) + delta({ content: 'pic> Пример <tool_call>' }) + end,
        ),
    );
    const onDelta = vi.fn();
    const reply = await streamLlamaCppText(args(fetchImpl, { toolResults, onDelta }));
    expect(reply.text).toBe('<topic> Пример <tool_call>');
    expect(onDelta.mock.calls.flat().join('')).toBe(reply.text);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('llama.cpp endpoint and DNS boundary', () => {
  it('cancels a stalled DNS lookup without opening a socket', async () => {
    const abort = new AbortController();
    const resolve = vi.fn(
      () => new Promise<Array<{ address: string; family: number }>>(() => undefined),
    );
    const pending = createLlamaCppFetch({ resolve })('http://fixture.internal:8080/v1/models', {
      signal: abort.signal,
    });
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(resolve).toHaveBeenCalledOnce();
  });
  it.each([
    ['127.0.0.1', base],
    ['machine-name', 'http://machine-name:8080'],
    ['host.lan:8090', 'http://host.lan:8090'],
    ['https://host.lan/v1/', 'https://host.lan:8080'],
    ['http://127.0.0.1:80/v1', 'http://127.0.0.1:80'],
    ['https://host.lan:443', 'https://host.lan:443'],
    ['http://[::1]/v1', 'http://[::1]:8080'],
    ['[fd12::7]:8085', 'http://[fd12::7]:8085'],
    ['http://[fd7a:115c:a1e0::7]', 'http://[fd7a:115c:a1e0::7]:8080'],
  ])('normalizes %s without changing explicit ports', (input, expected) => {
    expect(normalizeLlamaCppBaseUrl(input)).toBe(expected);
    expect(normalizeLlamaCppBaseUrl(expected)).toBe(expected);
  });
  it.each([
    'http://169.254.169.254',
    'http://100.100.100.200',
    'http://8.8.8.8',
    'http://0.0.0.0',
    'http://[fe80::1]',
    'http://[fd00:ec2::254]',
    'https://[FD00:0EC2:0000:0000:0000:0000:0000:0254]:8080/v1',
    '[fd00:ec2:0:0::0254]:8080',
    'http://[::ffff:169.254.169.254]',
    'http://[::ffff:127.0.0.1]',
    'http://user:secret@127.0.0.1',
    'http://127.0.0.1/other',
    'http://127.0.0.1?x=1',
    'http://127.0.0.1#x',
    'file:///etc/passwd',
    'http://127.0.0.1\n',
  ])('denies %s', (input) => {
    expect(() => normalizeLlamaCppBaseUrl(input)).toThrow(LlamaCppError);
  });
  it.each([
    'fd00:ec2::254',
    'FD00:0EC2:0000:0000:0000:0000:0000:0254',
    'fd00:ec2:0:0::0254',
    'fd00:ec2::0.0.2.84',
  ])('denies the raw AWS metadata IPv6 address %s canonically', (address) => {
    expect(llamaCppPrivateAddress(address)).toBe(false);
  });
  it.each([
    {
      url: 'http://[FD00:0EC2::0254]:8080/v1/models',
      host: 'fd00:ec2::254',
      addresses: [],
    },
    {
      url: 'http://fixture.internal:8080/v1/models',
      host: 'fixture.internal',
      addresses: [{ address: 'FD00:0EC2:0000:0000:0000:0000:0000:0254', family: 6 }],
    },
    {
      url: 'http://fixture.internal:8080/v1/models',
      host: 'fixture.internal',
      addresses: [
        { address: '127.0.0.1', family: 4 },
        { address: 'fd00:ec2:0:0::0254', family: 6 },
      ],
    },
  ])('denies allowlisted IPv6 metadata through $url before a socket opens', async (entry) => {
    const connect = vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => {
      throw new Error('A denied metadata destination must never open a socket');
    });
    const resolve = vi.fn(async () => entry.addresses);
    try {
      await expect(
        createLlamaCppFetch({ allowedHosts: [entry.host], resolve })(entry.url),
      ).rejects.toMatchObject({ code: 'ai_llamacpp_url_denied' });
      expect(connect).not.toHaveBeenCalled();
      expect(resolve).toHaveBeenCalledTimes(entry.addresses.length ? 1 : 0);
    } finally {
      connect.mockRestore();
    }
  });
  it('does not let the optional host allowlist authorize public or metadata addresses', async () => {
    const fetchImpl = createLlamaCppFetch({
      allowedHosts: ['fixture.internal'],
      resolve: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    await expect(fetchImpl('http://fixture.internal:8080/v1/models')).rejects.toMatchObject({
      code: 'ai_llamacpp_url_denied',
    });
    expect(llamaCppPrivateAddress('100.64.0.2')).toBe(true);
    expect(llamaCppPrivateAddress('fd00::2')).toBe(true);
    expect(llamaCppPrivateAddress('fd00:ec2::255')).toBe(true);
    expect(llamaCppPrivateAddress('fd7a:115c:a1e0::7')).toBe(true);
  });
  it('fails closed for mixed private/public DNS answers before any socket', async () => {
    const resolve = vi.fn(async () => [
      { address: '127.0.0.1', family: 4 },
      { address: '8.8.8.8', family: 4 },
    ]);
    await expect(
      createLlamaCppFetch({ resolve })('http://fixture.internal:8080/v1/models'),
    ).rejects.toMatchObject({ code: 'ai_llamacpp_url_denied' });
    expect(resolve).toHaveBeenCalledOnce();
  });
  it('pins hostname resolution on the native socket, removes ambient headers, and rejects redirects', async () => {
    const received: Array<{
      host: string | undefined;
      key: string | undefined;
      persistent: string | string[] | undefined;
      cookie: string | undefined;
    }> = [];
    const server = createServer((req, res) => {
      received.push({
        host: req.headers.host,
        key: req.headers.authorization,
        persistent: req.headers['x-conversation-id'],
        cookie: req.headers.cookie,
      });
      if (req.url === '/props') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest' });
        res.end();
      } else {
        res.setHeader('Content-Type', 'application/json');
        res.end('{"data":[]}');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const resolve = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
      const fetchImpl = createLlamaCppFetch({ resolve });
      expect(
        await (
          await fetchImpl(`http://fixture.internal:${port}/v1/models`, {
            headers: {
              authorization: 'Bearer fixture-key',
              cookie: 'private=yes',
              'x-conversation-id': 'bad-persistent-id',
            },
          })
        ).json(),
      ).toEqual({ data: [] });
      expect(received[0]).toEqual({
        host: `fixture.internal:${port}`,
        key: 'Bearer fixture-key',
        persistent: undefined,
        cookie: undefined,
      });
      expect(resolve).toHaveBeenCalledOnce();
      await expect(fetchImpl(`http://fixture.internal:${port}/props`)).rejects.toMatchObject({
        code: 'ai_llamacpp_url_denied',
      });
      expect(received).toHaveLength(2);
      for (const counter of ['/v1/chat/completions/input_tokens', '/apply-template', '/tokenize']) {
        const url = 'http://fixture.internal:' + port + counter;
        await expect(fetchImpl(url)).rejects.toMatchObject({ code: 'ai_llamacpp_url_denied' });
        await expect(fetchImpl(url + '?next=1', { method: 'POST' })).rejects.toMatchObject({
          code: 'ai_llamacpp_url_denied',
        });
        await (await fetchImpl(url, { method: 'POST', body: '{}' })).json();
      }
      expect(received).toHaveLength(5);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe('llama.cpp real-format discovery', () => {
  it('uses each model runtime context, never training context, and suppresses router autoload', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === '/v1/models')
        return Response.json({
          data: [
            { id: 'loaded:27b', meta: { n_ctx: 212992, n_ctx_train: 262144 } },
            { id: 'unloaded:8b', meta: { n_ctx_train: 131072 } },
            { id: 'other/model', meta: null },
          ],
        });
      expect(parsed.searchParams.get('autoload')).toBe('false');
      if (parsed.searchParams.get('model') === 'loaded:27b')
        return Response.json({ default_generation_settings: { n_ctx: 212992 } });
      if (parsed.searchParams.get('model') === 'other/model')
        return Response.json({ default_generation_settings: { n_ctx: 8192 } });
      return new Response('', { status: 503 });
    });
    expect(await discoverLlamaCpp({ baseUrl: base, apiKey: 'fixture-key', fetchImpl })).toEqual({
      baseUrl: base,
      models: [
        { id: 'loaded:27b', contextTokens: 212992, tools: false },
        { id: 'unloaded:8b', contextTokens: null, tools: false },
        { id: 'other/model', contextTokens: 8192, tools: false },
      ],
    });
    for (const [, init] of fetchImpl.mock.calls)
      expect(init).toMatchObject({
        redirect: 'error',
        headers: { authorization: 'Bearer fixture-key' },
      });
  });
  it('supports an unauthenticated empty catalog without fabricating a model', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    expect((await discoverLlamaCpp({ baseUrl: base, fetchImpl })).models).toEqual([]);
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  });
  it.each([401, 403])(
    'redacts %s authentication failures without returning ASA session 401',
    async (status) => {
      await expect(
        discoverLlamaCpp({
          baseUrl: base,
          apiKey: 'secret-fixture',
          fetchImpl: async () => new Response('secret-fixture private-host body', { status }),
        }),
      ).rejects.toMatchObject({ code: 'ai_llamacpp_auth', status: 502, applyState: undefined });
    },
  );
  it.each([{ data: [{ id: 'dup' }, { id: 'dup' }] }, { data: 'bad' }, { data: [{ id: '' }] }])(
    'rejects malformed catalogs',
    async (payload) => {
      await expect(
        discoverLlamaCpp({ baseUrl: base, fetchImpl: async () => Response.json(payload) }),
      ).rejects.toMatchObject({ code: 'ai_llamacpp_invalid' });
    },
  );
});

describe('llama.cpp completions, SSE, tools and usage', () => {
  it('supports a validated working-file call and its subsequent model round', async () => {
    const toolArgs = { name: 'fixture.html', content: '<main>Готово</main>' };
    const tools = workingFileTools();
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.parallel_tool_calls).toBe(false);
      if (body.messages.at(-1).role === 'tool') {
        expect(body.messages.at(-1).tool_call_id).toBe('working-file-call');
        expect(body.messages.at(-2).tool_calls[0].function.arguments).toBe(
          JSON.stringify(toolArgs),
        );
        return new Response(delta({ content: 'Файл создан.' }) + finish() + 'data: [DONE]\n\n');
      }
      return new Response(
        delta({
          tool_calls: [
            {
              index: 0,
              id: 'working-file-call',
              type: 'function',
              function: { name: 'create_working_file', arguments: JSON.stringify(toolArgs) },
            },
          ],
        }) +
          finish('tool_calls') +
          'data: [DONE]\n\n',
      );
    });
    const first = await streamLlamaCppText(args(fetchImpl, { tools }));
    expect(first.toolCalls).toEqual([{ name: 'create_working_file', arguments: toolArgs }]);
    const second = await streamLlamaCppText(
      args(fetchImpl, {
        tools,
        toolResults: [{ call: first.toolCalls![0]!, content: '{"version":1,"status":"created"}' }],
      }),
    );
    expect(second.text).toBe('Файл создан.');
  });
  it('requires live vision metadata for the selected model without router autoload', async () => {
    for (const [value, ok] of [
      [true, true],
      [false, false],
      ['true', false],
      [null, false],
    ] as const) {
      const fetchImpl = vi.fn<typeof fetch>(async () =>
        Response.json({ modalities: { vision: value } }),
      );
      expect(await llamaCppPageVision(args(fetchImpl))).toBe(ok);
      expect(fetchImpl).toHaveBeenCalledWith(
        base + '/props?model=fixture%3A27b&autoload=false',
        expect.objectContaining({ method: 'GET', redirect: 'error' }),
      );
    }
    expect(await llamaCppPageVision(args(async () => new Response(null, { status: 404 })))).toBe(
      false,
    );
  });
  it('uses only unambiguous selected-model metadata when a gateway omits /props', async () => {
    const current = { model: 'fixture:27b', capabilities: ['completion', 'multimodal'] };
    const other = { ...current, model: 'other' };
    for (const [status, models, ok] of [
      [404, [other, current], true],
      [404, [other], false],
      [404, [current, current], false],
      [404, [{ ...current, capabilities: ['completion'] }], false],
      [403, [current], false],
      [503, [current], false],
    ] as const) {
      const fetchImpl = vi.fn<typeof fetch>(async (url) =>
        String(url).endsWith('/v1/models')
          ? Response.json({ models })
          : new Response(null, { status }),
      );
      expect(await llamaCppPageVision(args(fetchImpl))).toBe(ok);
      expect(fetchImpl).toHaveBeenCalledTimes(status === 404 ? 2 : 1);
    }
  });
  it('keeps room for an answer on small local contexts', () => {
    expect([4096, 8192, 16384, 32768, 212992].map(llamaCppWebImageLimit)).toEqual([0, 1, 2, 4, 4]);
  });
  it('packs retrieved pixels once on the last user turn and reserves the measured input', async () => {
    const url = 'data:image/png;base64,' + 'A'.repeat(48000);
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/input_tokens')
        ? Response.json({ input_tokens: 7400 })
        : Response.json(completed()),
    );
    const result = await generateLlamaCppText(
      args(fetchImpl, {
        contextTokens: 8192,
        pageImages: [url],
        context: [
          { role: 'user', content: 'Before' },
          { role: 'assistant', content: 'OK' },
          { role: 'user', content: 'Now' },
        ],
      }),
    );
    expect(result.text).toBe('OK');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchImpl.mock.calls[1]![1]!.body));
    expect(body.messages[1].content).toBe('Before');
    expect(body.messages[3].content).toEqual([
      { type: 'text', text: 'Now' },
      { type: 'image_url', image_url: { url } },
    ]);
    expect(body.max_tokens).toBe(760);
  });
  it('places search pixels after the matching result, without duplicating them in the original question', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/input_tokens')
        ? Response.json({ input_tokens: 700 })
        : Response.json(completed()),
    );
    const pixels = ['data:image/png;base64,AAAA', 'data:image/jpeg;base64,BBBB'];
    await generateLlamaCppText(
      args(fetchImpl, {
        contextTokens: 8192,
        context: [{ role: 'user', content: 'Опиши фото' }],
        pageImages: pixels,
        toolResults: [
          { call: { name: 'image_search', arguments: { query: 'cats' } }, content: '{}' },
        ],
      }),
    );
    const { messages } = JSON.parse(String(fetchImpl.mock.calls.at(-1)![1]!.body));
    expect(messages.map((m: { role: string }) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(messages[1].content).toBe('Опиши фото');
    expect(messages.at(-1).content.slice(0, 2)).toEqual(
      pixels.map((url) => ({ type: 'image_url', image_url: { url } })),
    );
  });
  it('never asks the model server to fetch a remote image or sends pixels to a text tokenizer', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/input_tokens')
        ? new Response(null, { status: 404 })
        : Response.json(completed()),
    );
    for (const image of [
      'https://example.org/file.jpg',
      'data:image/svg+xml;base64,PGQ+',
      'data:image/png;base64,not an image',
    ]) {
      await expect(
        generateLlamaCppText(args(fetchImpl, { pageImages: [image] })),
      ).rejects.toMatchObject({ code: 'ai_llamacpp_invalid' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    await generateLlamaCppText(
      args(fetchImpl, {
        contextTokens: 8192,
        pageImages: ['data:image/webp;base64,' + 'A'.repeat(48000)],
      }),
    );
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toEqual([
      base + '/v1/chat/completions/input_tokens',
      base + '/v1/chat/completions',
    ]);
  });
  it('budgets all tool results and adapts the default output to a small confirmed context', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/input_tokens') || String(url).endsWith('/apply-template')
        ? new Response(null, { status: 404 })
        : Response.json(completed()),
    );
    await generateLlamaCppText(args(fetchImpl, { contextTokens: 8192 }));
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(2048);
    fetchImpl.mockClear();
    await expect(
      generateLlamaCppText(
        args(fetchImpl, {
          contextTokens: 8192,
          toolResults: [
            {
              call: { name: 'web_search', arguments: { query: 'fixture' } },
              content: 'x'.repeat(8192),
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'ai_llamacpp_context_exceeded' });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      base + '/v1/chat/completions/input_tokens',
      base + '/apply-template',
    ]);
  });
  it('keeps the system, newest complete prompt and complete recent turns under a legacy budget', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/input_tokens') || String(url).endsWith('/apply-template')
        ? new Response(null, { status: 404 })
        : Response.json(completed()),
    );
    const instructions = 's'.repeat(6600);
    const latest = 'Свежий вопрос: "цитата" 🙂';
    await generateLlamaCppText(
      args(fetchImpl, {
        contextTokens: 8192,
        instructions,
        context: [
          { role: 'user', content: 'old' },
          { role: 'assistant', content: 'escaped \\ " \n'.repeat(1400) },
          { role: 'user', content: 'recent' },
          { role: 'assistant', content: 'recent answer' },
          { role: 'user', content: latest },
        ],
      }),
    );
    const wire = String(fetchImpl.mock.calls.at(-1)?.[1]?.body);
    const { messages, max_tokens: maxTokens } = JSON.parse(wire);
    expect(messages).toEqual([
      { role: 'system', content: instructions },
      { role: 'user', content: 'recent' },
      { role: 'assistant', content: 'recent answer' },
      { role: 'user', content: latest },
    ]);
    expect(maxTokens).toBeGreaterThanOrEqual(128);
    expect(maxTokens).toBeLessThan(2048);
    expect(Buffer.byteLength(wire) + maxTokens + 512).toBeLessThanOrEqual(8192);
  });
  it('uses the same tool schemas and results in native token counting and inference', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/input_tokens')
        ? Response.json({ input_tokens: 7650 })
        : Response.json(completed()),
    );
    const tools = nativeTools({ search: true, weather: false });
    await generateLlamaCppText(
      args(fetchImpl, {
        contextTokens: 8192,
        instructions: 'и'.repeat(4200),
        tools,
        toolResults: [
          {
            call: { name: 'web_search', arguments: { query: 'test' } },
            content: 'source evidence',
          },
        ],
      }),
    );
    const input = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    const sent = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body));
    expect(input.messages).toEqual(sent.messages);
    expect(input.tools).toEqual(tools);
    expect(sent.tools).toEqual(tools);
    expect(sent.messages.at(-1)?.content).toBe('source evidence');
    expect(sent.max_tokens).toBe(8192 - 7650 - 32);
  });
  it.each([200, 400])(
    'keeps a recent whole turn after the full history gets status %s from the tokenizer',
    async (status) => {
      const fetchImpl = vi.fn<typeof fetch>(async (url, options) => {
        if (!String(url).endsWith('/input_tokens')) return Response.json(completed());
        const body = JSON.parse(String(options?.body));
        if (body.messages.length > 4 && status === 400) return new Response(null, { status });
        const input = body.messages.length > 4 ? 9200 : 5500;
        return Response.json({ input_tokens: input });
      });
      const recent = 'ответ'.repeat(1000);
      await generateLlamaCppText(
        args(fetchImpl, {
          contextTokens: 8192,
          instructions: 'инструкции'.repeat(450),
          context: [
            { role: 'user', content: 'old' },
            { role: 'assistant', content: 'outdated answer' },
            { role: 'user', content: 'recent' },
            { role: 'assistant', content: recent },
            { role: 'user', content: 'latest question' },
          ],
        }),
      );
      const sent = JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body));
      expect(sent.messages.slice(1)).toEqual([
        { role: 'user', content: 'recent' },
        { role: 'assistant', content: recent },
        { role: 'user', content: 'latest question' },
      ]);
      expect(sent.max_tokens).toBe(2048);
    },
  );
  it('uses JSON Chat Completions without Ollama or MTP parameters', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(completed()));
    const result = await generateLlamaCppText(
      args(fetchImpl, {
        contextTokens: 212992,
        maxOutputTokens: 2048,
        temperature: 0.5,
        topP: 0.9,
      }),
    );
    expect(result).toEqual({
      text: 'OK',
      stopped: false,
      usage: { inputTokens: 4, outputTokens: 1, actualModel: 'fixture:27b' },
    });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(base + '/v1/chat/completions');
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ stream: false, max_tokens: 2048, temperature: 0.5, top_p: 0.9 });
    expect(body).not.toHaveProperty('options');
    expect(body).not.toHaveProperty('mtp');
  });
  it('reads usage after finish and handles split UTF-8, CRLF, comments and reasoning', async () => {
    const bytes = new TextEncoder().encode(
      ': ping\r\n\r\n' +
        delta({ role: 'assistant', content: null }) +
        delta({ reasoning_content: 'думать' }) +
        delta({ content: 'Привет' }) +
        finish() +
        usage +
        'data: [DONE]\r\n\r\n',
    );
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
              controller.close();
            },
          }),
        ),
    );
    const onDelta = vi.fn();
    const onReasoningDelta = vi.fn();
    expect(await streamLlamaCppText(args(fetchImpl, { onDelta, onReasoningDelta }))).toEqual({
      text: 'Привет',
      stopped: false,
      usage: { inputTokens: 200002, outputTokens: 5, actualModel: 'fixture:27b' },
    });
    expect(onDelta).toHaveBeenCalledWith('Привет');
    expect(onReasoningDelta).toHaveBeenCalledWith('думать');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toHaveProperty(
      'stream_options.include_usage',
      true,
    );
  });
  it('assembles tool fragments, preserves call ID in continuation and does not execute the call', async () => {
    const tools = nativeTools({ search: true, weather: false });
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          delta({
            tool_calls: [
              { index: 0, id: 'call_fixture', function: { name: 'web_', arguments: '{"query":' } },
            ],
          }) +
            delta({
              tool_calls: [{ index: 0, function: { name: 'search', arguments: '"fixture"}' } }],
            }) +
            finish('tool_calls') +
            usage +
            'data: [DONE]\n\n',
        ),
    );
    const result = await streamLlamaCppText(args(fetchImpl, { tools }));
    expect(result.toolCalls).toEqual([{ name: 'web_search', arguments: { query: 'fixture' } }]);
    const continuation = vi.fn<typeof fetch>(async () => Response.json(completed('Tool read.')));
    await generateLlamaCppText(
      args(continuation, {
        tools,
        toolResults: [{ call: result.toolCalls![0]!, content: 'fixture result' }],
      }),
    );
    const messages = JSON.parse(String(continuation.mock.calls[0]?.[1]?.body)).messages;
    expect(messages.at(-2).tool_calls[0].id).toBe('call_fixture');
    expect(messages.at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'call_fixture',
      content: 'fixture result',
    });
  });
  it('does not execute an incomplete tool call at the output limit', async () => {
    await expect(
      streamLlamaCppText(
        args(
          async () =>
            new Response(
              delta({
                tool_calls: [
                  { index: 0, function: { name: 'web_search', arguments: '{"query":' } },
                ],
              }) +
                finish('length') +
                'data: [DONE]\n\n',
            ),
          { tools: nativeTools({ search: true, weather: false }) },
        ),
      ),
    ).rejects.toMatchObject({ code: 'ai_output_limit' });
  });
  it('preserves partial text but rejects premature EOF, embedded errors and malformed tools', async () => {
    await expect(
      streamLlamaCppText(args(async () => new Response(delta({ content: 'partial' }) + finish()))),
    ).rejects.toMatchObject({ code: 'ai_llamacpp_interrupted', partialText: 'partial' });
    await expect(
      streamLlamaCppText(
        args(
          async () =>
            new Response(
              delta({ content: 'partial' }) + frame({ error: { message: 'do not expose secret' } }),
            ),
        ),
      ),
    ).rejects.toMatchObject({ code: 'ai_llamacpp_upstream_error', partialText: 'partial' });
    await expect(
      streamLlamaCppText(
        args(
          async () =>
            new Response(
              delta({
                tool_calls: [{ index: 0, function: { name: 'web_search', arguments: '{}' } }],
              }) +
                finish('tool_calls') +
                'data: [DONE]\n\n',
            ),
          { tools: nativeTools({ search: true, weather: false }) },
        ),
      ),
    ).rejects.toMatchObject({ code: 'ai_tool_call_invalid' });
  });
  it('returns provider context overflow without raw response details', async () => {
    await expect(
      generateLlamaCppText(
        args(async () =>
          Response.json(
            { error: { type: 'exceed_context_size_error', message: 'private prompt secret' } },
            { status: 400 },
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: 'ai_llamacpp_context_exceeded', status: 400 });
  });
  it('preserves a long prompt and never fabricates zero usage', async () => {
    const content = 'context '.repeat(20000);
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'done' } }] }),
    );
    const result = await generateLlamaCppText(
      args(fetchImpl, { context: [{ role: 'user', content }], contextTokens: 212992 }),
    );
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).messages[1].content).toBe(
      content,
    );
    expect(result.usage).toBeUndefined();
    expect(
      parseLlamaCppText({
        choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
        usage: { prompt_tokens: -1, completion_tokens: '3' },
      }).usage,
    ).toBeUndefined();
  });
  it('propagates cancellation to the native stream and releases its slot', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    let requestSignal: AbortSignal | null | undefined;
    const fetchImpl: typeof fetch = async (_url, init) => {
      requestSignal = init?.signal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new TextEncoder().encode(delta({ content: 'one' })));
          },
          cancel,
        }),
      );
    };
    const result = await streamLlamaCppText(
      args(fetchImpl, { signal: controller.signal, onDelta: () => controller.abort() }),
    );
    expect(result).toEqual({ text: 'one', stopped: true });
    expect(requestSignal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect((await generateLlamaCppText(args(async () => Response.json(completed())))).text).toBe(
      'OK',
    );
  });
  it('rejects oversized frames rather than buffering an unbounded response', async () => {
    await expect(
      streamLlamaCppText(args(async () => new Response('data: ' + 'x'.repeat(1024 * 1024 + 1)))),
    ).rejects.toMatchObject({ code: 'ai_llamacpp_invalid' });
  });
});

describe('llama.cpp bounded slot queue', () => {
  it('bounds waiters, removes cancelled work, and grants the next request once', async () => {
    const queue = new LlamaCppQueue(1, 1000);
    const signal = new AbortController().signal;
    const release = await queue.acquire(signal);
    const abort = new AbortController();
    const waiting = queue.acquire(abort.signal);
    await expect(queue.acquire(signal)).rejects.toMatchObject({ code: 'ai_llamacpp_busy' });
    abort.abort();
    await expect(waiting).rejects.toBeDefined();
    const next = queue.acquire(signal);
    release();
    release();
    const end = await next;
    expect(queue.idle).toBe(false);
    end();
    expect(queue.idle).toBe(true);
  });
  it('times out queued work without releasing another active request', async () => {
    const queue = new LlamaCppQueue(1, 5);
    const signal = new AbortController().signal;
    const end = await queue.acquire(signal);
    await expect(queue.acquire(signal)).rejects.toMatchObject({ code: 'ai_llamacpp_busy' });
    expect(queue.idle).toBe(false);
    end();
    expect(queue.idle).toBe(true);
  });
});
