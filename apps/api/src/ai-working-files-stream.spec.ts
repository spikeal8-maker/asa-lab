import { AI_TOOL_IDS } from '@asa-lab/contracts';
import {
  TOOL_PROVIDERS,
  TOOL_TEST_ROOT,
  toolProviderRuntime,
  toolProviderResponse,
  isToolModelUrl,
} from './testing/ai-tool-provider.fixture';
import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import { AiChatService } from './ai-chat.service';
import { aiUsageQueryFixture } from './testing/ai-usage-query.fixture';

it.each(
  TOOL_PROVIDERS.flatMap((provider) =>
    [false, true].map((interrupted) => [provider, interrupted] as const),
  ),
)(
  'runs read then edit through the real %s chat loop, persists one short answer and sums every round usage',
  async (provider, interrupted) => {
    const owner = '11111111-1111-4111-8111-111111111111';
    const thread = '22222222-2222-4222-8222-222222222222';
    const request = '33333333-3333-4333-8333-333333333333';
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("to_regprocedure('public.ai_tool_policy_permit"))
        return { rows: [{ ready: true }] };
      if (sql.includes('SELECT ai_tool_policy_permit')) return { rows: [{ value: true }] };
      if (sql.includes('ai_tool_policy_snapshot'))
        return {
          rows: [
            {
              value: {
                revision: 1,
                tools: AI_TOOL_IDS.map((id) => ({ id, enabled: true, instructions: '' })),
              },
            },
          ],
        };
      const journal = aiUsageQueryFixture(sql);
      if (journal) return journal;
      if (sql.includes('ai_runtime_config'))
        return {
          rows: [toolProviderRuntime(provider)],
        };
      if (sql.includes('ai_ollama_runtime'))
        return {
          rows: [
            {
              enabled: provider === 'ollama',
              base_url: 'http://127.0.0.1:11434',
              model: 'fixture:8b',
              revision: 1,
            },
          ],
        };
      if (sql.includes('ai_text_begin')) return { rows: [{ admitted: true }] };
      if (sql.includes('ai_text_generation_context'))
        return { rows: [{ role: 'user', content: 'Измени заголовок змейки' }] };
      if (sql.includes('ai_text_messages_page')) return { rows: [] };
      if (sql.includes('ai_chat_finish'))
        expect(params[3]).toContain(
          interrupted ? 'Сохранён файл snake.html, версия 2.' : 'Заголовок обновлён.',
        );
      return { rows: [] };
    });
    let round = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith('/api/show'))
        return new Response(JSON.stringify({ capabilities: ['completion', 'tools'] }));
      expect(isToolModelUrl(String(url))).toBe(true);
      const body = JSON.parse(String(init?.body));
      expect(JSON.stringify(body)).toContain(
        '/image-generations/44444444-4444-4444-8444-444444444444/image',
      );
      expect(JSON.stringify(body)).toContain('Не подменяй её придуманными внешними фотографиями');
      expect(
        body.tools.map(
          (t: { name?: string; function?: { name: string } }) => t.name ?? t.function?.name,
        ),
      ).toContain('edit_working_file');
      round++;
      if (round === 3 && interrupted) return new Response('unavailable', { status: 503 });
      const message =
        round === 1
          ? {
              tool_calls: [
                {
                  function: {
                    name: 'read_working_file',
                    arguments: { name: 'snake.html', version: 1 },
                  },
                },
              ],
            }
          : round === 2
            ? {
                tool_calls: [
                  {
                    function: {
                      name: 'edit_working_file',
                      arguments: {
                        name: 'snake.html',
                        expectedVersion: 1,
                        edits: [{ oldText: 'Snake', newText: 'Змейка' }],
                      },
                    },
                  },
                ],
              }
            : { content: 'Заголовок обновлён.' };
      return toolProviderResponse(provider, {
        message,
        done: true,
        prompt_eval_count: 10,
        eval_count: 2,
        model: 'fixture:8b',
      });
    });
    const service = new AiChatService({ query } as unknown as pg.Pool, {
      fetchImpl,
      encryptionKey: TOOL_TEST_ROOT,
    });
    vi.spyOn(service.workingFiles, 'ready').mockResolvedValue(true);
    vi.spyOn(service, 'messages').mockResolvedValue([
      {
        id: 'image-message',
        role: 'assistant',
        requestId: 'old-request',
        createdAt: '2026-11-02T00:00:00Z',
        content: '',
        generatedImages: [
          {
            requestId: '44444444-4444-4444-8444-444444444444',
            width: 1024,
            height: 1024,
            mimeType: 'image/png',
            sizeBytes: 100,
            downloadUrl:
              '/api/ai/threads/' +
              thread +
              '/image-generations/44444444-4444-4444-8444-444444444444/image',
          },
        ],
      },
    ]);
    vi.spyOn(service.workingFiles, 'list').mockResolvedValue([]);
    const file = {
      id: 'file',
      name: 'snake.html',
      version: 1,
      headVersion: 1,
      content: '<h1>Snake</h1>',
      anchorRequestId: request,
      sourceMessageId: null,
      sourceBlock: null,
      updatedAt: '',
    };
    vi.spyOn(service.workingFiles, 'read').mockResolvedValue(file);
    const write = vi
      .spyOn(service.workingFiles, 'write')
      .mockResolvedValue({ ...file, version: 2, content: '<h1>Змейка</h1>' });
    const deltas: string[] = [];
    const activity = vi.fn();
    await service.sendStream(
      owner,
      thread,
      'Измени заголовок змейки',
      request,
      (delta) => deltas.push(delta),
      new AbortController().signal,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      activity,
    );
    expect(activity.mock.calls.filter(([event]) => event.tool === 'read_working_file')).toEqual([
      [{ tool: 'read_working_file', state: 'running' }],
      [
        {
          tool: 'read_working_file',
          state: 'complete',
          fileRead: { name: 'snake.html', version: 1 },
        },
      ],
    ]);
    expect(round).toBe(3);
    expect(deltas.join('')).toBe(interrupted ? '' : 'Заголовок обновлён.');
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.slice(0, 5)).toEqual([
      owner,
      thread,
      'snake.html',
      1,
      '<h1>Змейка</h1>',
    ]);
    const usage = query.mock.calls.find(([sql]) => sql.includes('ai_usage_finish'));
    if (interrupted) {
      expect(usage?.[1]).toContain('failed');
      return;
    }
    expect(usage?.[1]).toContain(30);
    expect(usage?.[1]).toContain(6);
  },
);
