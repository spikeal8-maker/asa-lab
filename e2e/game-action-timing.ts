import { expect, test, type Page } from '@playwright/test';

type Timing = { click?: number; local?: number; confirmed?: number; peer?: number };
type View = Window & { gameTimings?: Timing };

// Browser time origins differ across contexts. Only relative durations leave this probe.
export async function timeFirstMove(actor: Page, opponent: Page, game: 'chess' | 'checkers') {
  const piece =
    game === 'chess' ? '[data-square="e4"][data-piece="white-pawn"]' : '[data-piece-square="b4"]';
  await Promise.all(
    [actor, opponent].map((page, index) =>
      page.evaluate(
        ({ piece, peer }) => {
          const values: Timing = {};
          (window as View).gameTimings = values;
          const now = () => performance.timeOrigin + performance.now();
          if (!peer) {
            performance.clearResourceTimings();
            document.addEventListener(
              'pointerdown',
              () => {
                values.click = now();
              },
              { capture: true, once: true },
            );
          }
          const observer = new MutationObserver(() => {
            if (peer) {
              if (!document.querySelector(piece)) return;
              values.peer = now();
            } else {
              if (!values.click) return;
              if (document.querySelector(piece)) values.local ??= now();
              if (!values.local || !document.querySelector('.asa-online-moves li')) return;
              values.confirmed = now();
            }
            observer.disconnect();
          });
          observer.observe(document.body, { childList: true, subtree: true, attributes: true });
        },
        { piece, peer: index === 1 },
      ),
    ),
  );
  return async () => {
    await expect(actor.locator('.asa-online-moves li').first()).toBeVisible();
    const peer = await opponent.evaluate(() => (window as View).gameTimings!.peer!);
    const sample = await actor.evaluate((peer) => {
      const { click, local, confirmed } = (window as View).gameTimings!;
      const http = performance
        .getEntriesByType('resource')
        .find((entry) => /\/matches\/[^/]+\/commands$/.test(new URL(entry.name).pathname)) as
        PerformanceResourceTiming | undefined;
      if (!click || !local || !confirmed || !peer || !http)
        throw Error('Missing first move timing');
      return {
        localDom: local - click,
        httpStart: performance.timeOrigin + http.startTime - click,
        httpEnd: performance.timeOrigin + http.responseEnd - click,
        confirmationDom: confirmed - click,
        peerDom: peer - click,
      };
    }, peer);
    const body = JSON.stringify({ game, ms: sample });
    console.log('games-first-move', body);
    await test.info().attach('First move timings', { body, contentType: 'application/json' });
  };
}
