import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { GameObservation } from '../../contexts/games/infrastructure/game-observation';
import type { chessNetworkStorageContract } from './storage-contract';

export function platformStandingsContract(fixture: ReturnType<typeof chessNetworkStorageContract>) {
  type MemoryPrompt = { token: string; number: string };
  it('shares platform standings without sharing a pupil, a permission or a stale result', async () => {
    const f = await fixture();
    const other = await fixture();
    const policy = (school: typeof f, enabled = true) =>
      school.service.policy(
        school.source,
        school.classroomId,
        { enabled, scope: 'platform', expectedVersion: enabled ? 0 : 1 },
        randomUUID(),
      );
    await policy(f);
    await policy(other);
    const join = async (school: typeof f, index: number) => {
      const { source } = await school.seat('Private pupil ' + index);
      const { playerId, displayAlias: alias } = (await f.service.access(source)).player;
      return { source, playerId, alias };
    };
    const absent = await join(f, 0);
    const winner = await join(other, 1);
    const tied = [];
    for (let i = 2; i < 12; i++) tied.push(await join(f, i));
    tied.sort((a, b) => a.playerId.localeCompare(b.playerId));
    const ranked = [winner, ...tied];
    const viewers = [absent, ...ranked];
    const compare = async (stage: 'initial' | 'finish') => {
      const events: GameObservation[] = [];
      const read = ({ source }: typeof absent, mode: 'single' | 'batch') =>
        f.service.champions(
          {
            ...source,
            observe(event) {
              if (mode === 'batch') events.push(event);
              if (process.env['GAMES_STANDINGS_TRACE'] === '1') {
                const { operation, times, elapsedMs, reason, calculations, shared = false } = event;
                const metrics = { operation, times, elapsedMs, reason, calculations, shared };
                process.stdout.write(
                  'games-standings ' + JSON.stringify({ stage, mode, ...metrics }) + '\n',
                );
              }
            },
          },
          'memory',
          'platform',
        );
      const boards = await Promise.all(viewers.map((viewer) => read(viewer, 'batch')));
      const single = [];
      for (const viewer of viewers) single.push(await read(viewer, 'single'));
      expect(boards).toEqual(single);
      expect(events).toHaveLength(viewers.length);
      expect(events.filter((e) => e.shared)).toHaveLength(viewers.length - 1);
      expect(events.reduce((n, e) => n + (e.calculations ?? 0), 0)).toBe(1);
      expect(JSON.stringify(boards)).not.toMatch(
        /Private pupil|"(seed|face)"|[a-f0-9]{8}-[a-f0-9]{4}-|[a-f0-9]{64}/,
      );
      return boards;
    };
    const solve = async ({ source }: typeof absent, scope = 'platform', prompt?: MemoryPrompt) => {
      const round = prompt ?? ((await f.service.memory(source, scope)) as MemoryPrompt);
      const result = await f.service.memory(source, scope, round.token, round.number);
      return (result as { next: MemoryPrompt }).next;
    };
    // The missing entrant has a personal record, but no result in this tournament.
    await solve(absent, 'classroom');
    const initial = await compare('initial');
    expect(initial[0]).toMatchObject({ personal: 3, recent: null, leaders: [] });
    // A tie must follow player IDs, even when the scores arrive in reverse order.
    const next = new Map<string, MemoryPrompt>();
    for (const player of [...ranked].reverse()) next.set(player.playerId, await solve(player));
    await solve(winner, 'platform', next.get(winner.playerId));
    const finish = await compare('finish');
    for (const [rank, viewer] of viewers.entries()) {
      const board = finish[rank]!;
      const recent = rank === 0 ? null : rank === 1 ? 4 : 3;
      expect(board).toMatchObject({
        personal: recent ?? 3,
        recent,
        self: { alias: viewer.alias, me: true },
        leaders: ranked.slice(0, 10).map((player, index) => ({
          alias: player.alias,
          rank: index + 1,
          score: index === 0 ? 4 : 3,
          me: player === viewer,
          honors: [index < 3 ? 'memory' : 'memory-10'],
        })),
      });
      expect(board.self.rank).toBe(rank || undefined);
      expect(board.self.score).toBe(recent ?? undefined);
      expect(board.self.honors).toEqual(
        rank === 0 || rank > 10 ? [] : [rank <= 3 ? 'memory' : 'memory-10'],
      );
      expect(board.leaders.filter((row) => !row.me && 'editable' in row)).toEqual([]);
    }
    // School and class reads must keep their separate filters.
    await solve(absent, 'school');
    const scoped = (viewer: typeof absent, scope: string) =>
      f.service.champions(viewer.source, 'memory', scope);
    expect((await scoped(winner, 'school')).leaders).toEqual([]);
    expect((await scoped(winner, 'classroom')).leaders).toEqual([]);
    expect((await scoped(absent, 'school')).self).toMatchObject({ rank: 1, score: 3 });
    expect((await scoped(absent, 'classroom')).self).toMatchObject({ rank: 1, score: 3 });
    expect((await scoped(absent, 'platform')).self.rank).toBeUndefined();
    await policy(other, false);
    const last = ranked.at(-1)!;
    const board = ({ source }: typeof absent) => f.service.champions(source, 'memory', 'platform');
    const [, promoted] = await Promise.all([
      expect(board(winner)).rejects.toMatchObject({ code: 'POLICY_DENIED' }),
      board(last),
    ]);
    expect(promoted.self).toMatchObject({ rank: 10, honors: ['memory-10'] });
    await solve(last, 'platform', next.get(last.playerId));
    const [updated, peer] = await Promise.all([board(last), board(absent)]);
    expect(updated).toMatchObject({ personal: 4, recent: 4, self: { rank: 1, score: 4 } });
    expect(peer.leaders[0]).toMatchObject({ alias: last.alias, me: false, score: 4 });
    for (const game of ['chess', 'checkers', 'schulte', 'chess-bots', 'checkers-bots']) {
      const read = ({ source }: typeof last) => f.service.champions(source, game, 'platform');
      const [current, other] = await Promise.all([read(last), read(absent)]);
      expect(current).toEqual(await read(last));
      expect(other).toEqual(await read(absent));
      expect(current.self.honors).toContain('memory');
    }

    await f.service.namePolicy(f.source, f.classroomId, true, 0);
    await f.service.renamePlayer(last.source, 'memory', 'Память');
    const [named, seen] = await Promise.all([board(last), board(absent)]);
    expect(named.self).toMatchObject({ alias: 'Память', editable: true, custom: true });
    expect(seen).toEqual(await board(absent));
    expect(seen.leaders[0]).toMatchObject({ alias: 'Память', me: false });
    await f.service.namePolicy(f.source, f.classroomId, false, 1);
    const [hidden, fromPeer] = await Promise.all([board(last), board(absent)]);
    expect(hidden.self).toMatchObject({ alias: last.alias, editable: false, custom: false });
    expect(fromPeer.leaders[0]!.alias).toBe(last.alias);

    // A real account's name is available only in the owner's private view.
    await f.admin.query("UPDATE profiles SET display_name='Private teacher' WHERE account_id=$1", [
      f.identity['account_id'],
    ]);
    const one = (await f.service.memory(f.source, 'platform')) as MemoryPrompt;
    const two = (await f.service.memory(f.source, 'platform', one.token, one.number)) as {
      next: MemoryPrompt;
    };
    await f.service.memory(f.source, 'platform', two.next.token, two.next.number);
    const accountBoard = (school: typeof f) =>
      f.service.champions(school.source, 'memory', 'platform');
    const [publicView, privateView] = await Promise.all([accountBoard(other), accountBoard(f)]);
    expect(privateView).toEqual(await accountBoard(f));
    expect(publicView).toEqual(await accountBoard(other));
    expect(privateView.self.alias).toBe('Private teacher');
    expect(privateView.leaders.some((row) => row.me && row.alias === 'Private teacher')).toBe(true);
    expect(JSON.stringify(publicView)).not.toContain('Private teacher');
  }, 60_000);
}
