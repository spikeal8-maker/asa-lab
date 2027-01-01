import { randomUUID } from 'node:crypto';

const roundPath = '/api/games/memory/round';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkScope(scope) {
  if (!['platform', 'school', 'classroom'].includes(scope)) {
    throw new Error('memory-invalid-scope');
  }
}

// Only during synthetic class preparation, never as part of the measured learner flow.
export async function prepareMemoryClass(request, classroomId, scope = 'platform') {
  checkScope(scope);
  if (!uuid.test(classroomId)) throw new Error('memory-invalid-class');
  const path = '/api/games/chess/policy/' + classroomId;
  const policy = await request('setup.memory-policy', path);
  if (policy?.enabled !== false || policy.version !== 0) {
    throw new Error('memory-new-class-required');
  }
  const enabled = await request('setup.memory-enable', path, {
    method: 'PUT',
    headers: { 'idempotency-key': randomUUID() },
    body: { enabled: true, scope, expectedVersion: 0 },
  });
  if (enabled?.enabled !== true || enabled.scope !== scope || enabled.version !== 1) {
    throw new Error('memory-policy-unconfirmed');
  }
  return { memoryScope: scope };
}

function checkChallenge(value, length, previous) {
  if (
    !uuid.test(value?.token) ||
    value.token === previous ||
    typeof value.number !== 'string' ||
    value.number.length !== length ||
    !/^[1-9][0-9]+$/.test(value.number)
  ) {
    throw new Error('memory-invalid-challenge');
  }
}

// NumberMemory.tsx display time, then 250 ms per synthetic keypress.
function turnMs(length) {
  return 3000 + (length - 3) * 400 + length * 250;
}

// Only for a single clean, shared platform tournament. Ties are ordered by opaque player id.
function tournament({ users, intervalMs }, board, best) {
  const scores = Array(10).fill(0);
  let cost = 0;
  let ceiling = 2;
  for (let n = 3; n <= 9 && cost + turnMs(n) <= intervalMs * 0.85; n++) {
    cost += turnMs(n);
    ceiling = n;
  }
  scores[ceiling]++; // Actor 0 is the only one aiming for nine digits.
  for (let start = 1; start <= Math.min(6, users - 1); start++) {
    const score = Math.min(ceiling, 3 + (start % 6));
    scores[score] += 1 + Math.floor((users - 1 - start) / 6);
  }
  const above = scores.slice(best + 1).reduce((count, n) => count + n, 0);
  if (board.self.rank <= above || board.self.rank > above + scores[best]) {
    throw new Error('memory-rank-mismatch');
  }
  const top = [];
  for (let n = ceiling; n >= 3 && top.length < 10; n--) {
    for (let i = 0; i < scores[n] && top.length < 10; i++) top.push(n);
  }
  if (top.length !== board.leaders.length || top.some((n, i) => board.leaders[i].score !== n)) {
    throw new Error('memory-tournament-mismatch');
  }
}

function checkResult(board, personal, score) {
  const { self, leaders } = board;
  if (
    board.personal !== personal ||
    board.recent !== score ||
    self.score !== score ||
    !Number.isSafeInteger(self.rank) ||
    self.rank < 1 ||
    !leaders.length ||
    leaders.length > 10
  ) {
    throw new Error('memory-record-mismatch');
  }
  for (const [i, row] of leaders.entries()) {
    if (
      row?.rank !== i + 1 ||
      !Number.isSafeInteger(row.score) ||
      row.score < 3 ||
      row.score > 18 ||
      (i > 0 && row.score > leaders[i - 1].score) ||
      row.me !== (row.rank === self.rank) ||
      (row.me && row.score !== score)
    ) {
      throw new Error('memory-leaderboard-mismatch');
    }
  }
  if (self.rank > leaders.length && (leaders.length < 10 || leaders.at(-1).score < score)) {
    throw new Error('memory-leaderboard-incomplete');
  }
}

// Rated "Запомни число" on the isolated benchmark. Local practice has no score writes.
export async function games(ctx) {
  const { id, fixture, request, intervalMs, sleep, gamesOnly } = ctx;
  const scope = fixture.memoryScope ?? 'platform';
  checkScope(scope);
  if (!Number.isFinite(intervalMs) || intervalMs < 8000) throw new Error('memory-short-interval');

  async function catalog() {
    const [modules, access] = await Promise.all([
      request('read.memory-modules', '/api/modules'),
      request('read.memory-catalog', '/api/games/access?game=all'),
    ]);
    if (!Array.isArray(modules?.items) || access?.memory?.granted !== true) {
      throw new Error('memory-catalog-denied');
    }
  }

  async function standings() {
    const data = await request(
      'read.memory-standings',
      '/api/games/champions/memory?scope=' + scope + '&size=5&days=30',
    );
    if (!Array.isArray(data?.leaders) || data.self?.me !== true) {
      throw new Error('memory-invalid-board');
    }
    return data;
  }

  await catalog();
  const admission = await request('read.memory-admission', '/api/games/access?game=memory');
  if (admission?.granted !== true) throw new Error('memory-denied');
  const access = await request('read.memory-scope', '/api/games/memory/access');
  if (access?.allowed !== true || !Array.isArray(access.scopes) || !access.scopes.includes(scope)) {
    throw new Error('memory-scope-denied');
  }
  const initial = await standings();
  for (const value of [initial.personal, initial.recent]) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 3 || value > 18)) {
      throw new Error('memory-invalid-record');
    }
  }
  if (gamesOnly && (initial.personal !== null || initial.recent !== null)) {
    throw new Error('memory-fresh-player-required');
  }

  const shared = gamesOnly && scope === 'platform';
  if (shared && initial.leaders.length) throw new Error('memory-empty-tournament-required');
  let best = initial.personal ?? 0;
  let recent = initial.recent ?? 0;
  let played = false;
  return {
    async tick(round) {
      if (round > 0) await catalog();
      const ability = shared && id === 0 ? 9 : 3 + (id % 6);
      const target = round === 0 ? ability : Math.max(3, ability - ((id + round) % 3));
      let challenge = await request('write.memory-start', roundPath, {
        method: 'POST',
        body: { scope },
      });
      checkChallenge(challenge, 3);
      let elapsed = 0;
      for (let n = 3; n <= target + 1 && elapsed + turnMs(n) <= intervalMs * 0.85; n++) {
        // Mirror the active Games page's periodic permission refresh on long attempts.
        if (elapsed < 30000 && elapsed + turnMs(n) >= 30000) {
          await sleep(30000 - elapsed);
          await catalog();
          await sleep(turnMs(n) - (30000 - elapsed));
        } else {
          await sleep(turnMs(n));
        }
        elapsed += turnMs(n);
        const { number, token } = challenge;
        const correct = n <= target;
        const answer = correct ? number : (number[0] === '1' ? '2' : '1') + number.slice(1);
        const receipt = await request('write.memory-answer', roundPath, {
          method: 'POST',
          body: { scope, token, answer },
        });
        const score = correct ? n : 0;
        best = Math.max(best, score);
        recent = Math.max(recent, score);
        played = true;
        if (receipt?.correct !== correct || receipt.score !== score || receipt.best !== best) {
          throw new Error('memory-receipt-mismatch');
        }
        if (correct) {
          checkChallenge(receipt.next, n + 1, token);
          challenge = receipt.next;
        } else if (receipt.next !== undefined) {
          throw new Error('memory-unexpected-next');
        }
      }
      if (intervalMs >= 60000 && elapsed < 30000) {
        await sleep(30000 - elapsed);
        await catalog();
      }
    },
    async finish() {
      if (!played) throw new Error('memory-no-scores');
      const board = await standings();
      checkResult(board, best, recent);
      if (shared) tournament(ctx, board, best);
    },
  };
}
