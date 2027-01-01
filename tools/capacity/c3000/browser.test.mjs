import test from 'node:test';
import assert from 'node:assert/strict';
import { preflight, probe, sameHost } from './browser.mjs';

const origin = 'http://127.0.0.1:4612';
const fixture = {
  runId: '512c82fd-feb7-4e84-958f-aee7bd40ec05',
  kind: 'seat',
  credentials: { code: 'ABC DEF XYZ', studentCode: 'XU7J6K' },
  memoryScope: 'platform',
  seatId: 'abb6213e-83a3-4fdb-a2f0-1598d397086c',
  classroomId: 'a66e84ba-f399-44c9-85a8-dfb8b2f3ce05',
};

test('browser requires a fresh lab marker and opt-in before opening anything', async () => {
  let calls = 0;
  const send = async (url, opts) => {
    calls++;
    assert.equal(url, origin + '/health/live');
    assert.equal(opts.redirect, 'error');
    return new Response('{}', { headers: { 'x-c3000-run': fixture.runId } });
  };
  await assert.rejects(preflight(fixture, '', send), /opt-in/);
  await assert.rejects(preflight({ ...fixture, kind: 'account' }, 'isolated', send), /seat/);
  assert.equal(calls, 0);
  await assert.rejects(
    preflight(fixture, 'isolated', async () => new Response()),
    /wrong-host/,
  );
  await preflight(fixture, 'isolated', send);
  assert.equal(calls, 1);
  assert.equal(sameHost(origin + '/api/games'), true);
  assert.equal(sameHost('http://127.0.0.1:4610/'), false);
  assert.equal(sameHost('https://example.org/'), false);
  assert.equal(sameHost('http://127.0.0.1:4612@example.org/'), false);
});

// Exercise the UI controller locally, with no Playwright launch or network access.
function makePage({ seat = fixture.seatId, saved = 3, marker = fixture.runId } = {}) {
  const calls = [];
  const scores = '/api/games/champions/memory?scope=platform&size=5&days=30';
  const round = '/api/games/memory/round';
  const next = [
    [
      '/api/class-join/studentseat',
      { authenticated: true, student: { seatId: seat }, classroom: { id: fixture.classroomId } },
    ],
    [scores, { self: { me: true }, recent: null, personal: null }],
    [round, { number: '581' }],
    [round, { correct: true, score: 3, best: 3 }],
    [scores, { self: { me: true, score: 3, rank: 1 }, recent: saved, personal: saved }],
  ];
  return {
    calls,
    goto: async (url) => assert.equal(sameHost(url), true),
    reload: async () => calls.push('reload'),
    getByLabel: () => ({
      waitFor: async () => {},
      fill: async (value) => assert.equal(value, fixture.credentials.studentCode),
      pressSequentially: async (value) => assert.equal(value, '581'),
    }),
    getByRole: (_, { name }) => ({
      click: async () => calls.push(name),
      waitFor: async () => calls.push(name),
    }),
    locator: () => ({ waitFor: async () => {}, textContent: async () => '581' }),
    waitForResponse: async (matches) => {
      const [path, data] = next.shift();
      const response = {
        url: () => origin + path,
        headers: () => ({ 'x-c3000-run': marker }),
        request: () => ({ method: () => (path === scores ? 'GET' : 'POST') }),
        ok: () => true,
        json: async () => data,
      };
      assert.equal(matches(response), true);
      return response;
    },
  };
}

test('probe checks the ranked UI, reloads and withholds a capacity verdict', async () => {
  const page = makePage();
  const result = await probe(page, fixture);
  assert.equal(result.capacity, 'NOT_MEASURED');
  assert.equal(result.score, 3);
  assert.ok(result.ms.openToReady >= 0);
  assert.ok(page.calls.includes('Дальше · 4 цифры'));
  assert.ok(page.calls.includes('reload'));
  assert.equal(page.calls.filter((label) => label === 'Играть: Запомни число').length, 2);
  assert.ok(!JSON.stringify(result).includes(fixture.credentials.studentCode));
});

test('wrong login, different host or stale standings never count as a browser success', async () => {
  await assert.rejects(probe(makePage({ seat: 'wrong' }), fixture), /wrong-identity/);
  await assert.rejects(probe(makePage({ saved: null }), fixture), /persisted/);
  await assert.rejects(probe(makePage({ marker: 'different' }), fixture), /lost-lab-marker/);
});
