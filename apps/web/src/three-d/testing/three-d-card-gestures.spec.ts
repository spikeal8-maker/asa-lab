// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindThreeDCardGestures } from '../three-d-card-gestures';

const detach: Array<() => void> = [];
let motion: EventTarget & { matches: boolean };
beforeEach(() => {
  vi.useFakeTimers();
  motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => motion);
});
afterEach(() => {
  for (const dispose of detach.splice(0)) dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function card() {
  const root = document.createElement('article');
  root.className = 'project-card';
  const image = document.createElement('div');
  const title = document.createElement('span');
  root.append(image, title);
  document.body.append(root);
  image.getBoundingClientRect = () => new DOMRect(0, 0, 200, 150);
  const preview = { start: vi.fn(), stop: vi.fn(), point: vi.fn() };
  detach.push(bindThreeDCardGestures(image, preview));
  const open = vi.fn();
  root.addEventListener('click', open);
  const click = (detail = 1) =>
    image.dispatchEvent(new MouseEvent('click', { detail, bubbles: true, cancelable: true }));
  const fire = (
    type: string,
    x: number,
    y: number,
    pointerType = 'touch',
    id = 1,
    target: HTMLElement = image,
  ) =>
    target.dispatchEvent(
      Object.assign(
        new MouseEvent('pointer' + type, {
          bubbles: type !== 'enter' && type !== 'leave',
          cancelable: true,
          clientX: x,
          clientY: y,
        }),
        { pointerType, pointerId: id, isPrimary: id === 1 },
      ),
    );
  const swipe = () => {
    fire('down', 50, 50);
    fire('move', 100, 52);
    fire('up', 100, 52);
    fire('leave', 100, 52, 'touch', 1, root);
  };
  return { ...preview, fire, swipe, click, open, root, title };
}

it('keeps taps, vertical scroll, shelf drags and two fingers out of the card renderer', () => {
  const c = card();
  c.fire('enter', 40, 40, 'touch', 1, c.root);
  c.fire('down', 40, 40);
  c.fire('move', 45, 37);
  c.fire('up', 45, 37);
  expect(c.click()).toBe(true);
  expect(c.open).toHaveBeenCalledOnce();
  c.fire('down', 40, 40);
  expect(c.fire('move', 45, 72)).toBe(true);
  c.fire('move', 130, 73);
  c.fire('down', 40, 40, 'touch', 1, c.title);
  c.fire('move', 140, 40, 'touch', 1, c.title);
  c.fire('down', 40, 40);
  c.fire('down', 110, 40, 'touch', 2);
  c.fire('move', 120, 40);
  vi.runAllTimers();
  expect(c.start).not.toHaveBeenCalled();
});

it('rotates continuously across swipes, ignores the associated clicks and lets the next tap open', () => {
  const c = card();
  c.swipe();
  expect(c.point).toHaveBeenLastCalledWith(1.25, 0);
  expect(c.click()).toBe(false);
  vi.advanceTimersByTime(700);
  c.swipe();
  expect(c.point).toHaveBeenLastCalledWith(2.5, 0);
  expect(c.start).toHaveBeenCalledOnce();
  expect(c.stop).not.toHaveBeenCalled();
  expect(c.open).not.toHaveBeenCalled();
  c.fire('down', 50, 50);
  c.fire('up', 50, 50);
  expect(c.click()).toBe(true);
  expect(c.open).toHaveBeenCalledOnce();
  expect(c.stop).toHaveBeenCalledOnce();
});

it('does not swallow keyboard activation, even if a swipe emitted no compatibility click', () => {
  const c = card();
  c.swipe();
  expect(c.click(0)).toBe(true);
  expect(c.open).toHaveBeenCalledOnce();
});

it('delays mouse hover, transfers the one live preview and releases an idle touch view', () => {
  const a = card(),
    b = card();
  a.fire('enter', 50, 75, 'mouse', 1, a.root);
  vi.advanceTimersByTime(179);
  expect(a.start).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(a.start).toHaveBeenCalledOnce();
  a.fire('move', 150, 75, 'mouse');
  expect(a.point).toHaveBeenLastCalledWith(0.5, 0);
  b.swipe();
  expect(a.stop).toHaveBeenCalledOnce();
  expect(b.start).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(4000);
  expect(b.stop).toHaveBeenCalledOnce();
});

it('starts on the first mouse move after a late mount without delaying for every move', () => {
  const c = card();
  c.fire('move', 90, 75, 'mouse');
  vi.advanceTimersByTime(160);
  c.fire('move', 130, 75, 'mouse');
  vi.advanceTimersByTime(20);
  expect(c.start).toHaveBeenCalledOnce();
  c.fire('leave', 210, 75, 'mouse', 1, c.root);
  expect(c.stop).toHaveBeenCalledOnce();
  c.fire('move', 130, 70, 'mouse');
  c.fire('leave', 210, 70, 'mouse', 1, c.root);
  vi.runAllTimers();
  expect(c.start).toHaveBeenCalledOnce();
});

it('honours cancellation, hidden documents, reduced motion and unmount', () => {
  const c = card();
  c.fire('down', 50, 50);
  c.fire('move', 10, 52);
  c.fire('cancel', 10, 52);
  expect(c.stop).toHaveBeenCalledOnce();
  c.swipe();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(c.stop).toHaveBeenCalledTimes(2);
  c.swipe();
  hidden.mockReturnValue(false);
  c.fire('enter', 50, 75, 'mouse', 1, c.root);
  motion.matches = true;
  motion.dispatchEvent(new Event('change'));
  c.swipe();
  vi.runAllTimers();
  expect(c.start).toHaveBeenCalledTimes(2);
  motion.matches = false;
  c.swipe();
  detach.pop()!();
  c.swipe();
  vi.runAllTimers();
  expect(c.start).toHaveBeenCalledTimes(3);
  expect(c.stop).toHaveBeenCalledTimes(3);
});
