// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import {
  NativeOpticalPresentation,
  type NativeOpticalObservation,
} from '../native-optical-presentation';
function observation(token = 'one'): NativeOpticalObservation {
  return {
    result: { components: [] } as unknown as NativeOpticalObservation['result'],
    frame: {
      token,
      atMicroseconds: 1000,
      brightness: new Map([
        ['red', 70],
        ['green', 0],
      ]),
      arduinoLStates: new Map([['uno', true]]),
    },
    ledAssets: new Map([
      ['red', {}],
      ['green', {}],
    ]) as unknown as NativeOpticalObservation['ledAssets'],
  };
}
describe('mounted-owner native optical projection port', () => {
  it('proposes the new vector and its exact rollback in one notification before ACK', () => {
    const port = new NativeOpticalPresentation(),
      first = observation(),
      second = observation('second');
    port.setObservation(first);
    const changed = vi.fn(),
      committed = vi.fn();
    port.subscribe(changed);
    port.subscribeCommitted(committed);
    port.propose(second, first.ledAssets);
    expect(changed).toHaveBeenCalledOnce();
    expect(committed).not.toHaveBeenCalled();
    expect(port.getCommittedSnapshot()).toBe(first);
    expect(port.getObservationSnapshot()).toBe(second);
    expect(port.getSnapshot().rollback).toBe(first.ledAssets);
    port.commit(second);
    expect(port.getCommittedSnapshot()).toBe(second);
    expect(committed).toHaveBeenCalledOnce();
    expect(port.getSnapshot().rollback).toBeNull();
  });
  it('isolates scalar clock subscribers from optical snapshots and releases them on unmount', () => {
    const port = new NativeOpticalPresentation(),
      optical = vi.fn(),
      clock = vi.fn();
    port.subscribe(optical);
    const dispose = port.subscribeClock(clock);
    const snapshot = port.getSnapshot();
    port.setClock(1_000_000);
    port.setClock(1_000_000);
    expect(port.readClock()).toBe(1_000_000);
    expect(port.getSnapshot()).toBe(snapshot);
    expect(optical).not.toHaveBeenCalled();
    expect(clock).toHaveBeenCalledTimes(1);
    dispose();
    port.setClock(0);
    expect(clock).toHaveBeenCalledTimes(1);
  });

  it('publishes proposed leaves without exposing an unacknowledged canonical result', () => {
    const port = new NativeOpticalPresentation(),
      next = observation(),
      notify = vi.fn();
    const unsubscribe = port.subscribe(notify);
    port.setObservation(next, true);
    expect(port.getSnapshot().observation).toBe(next);
    expect(port.getSnapshot().committed).toBeNull();
    port.commit(next);
    expect(port.getSnapshot().committed).toBe(next);
    expect(notify).toHaveBeenCalledTimes(2);
    unsubscribe();
    port.setObservation(null);
    expect(notify).toHaveBeenCalledTimes(2);
  });
  it('only wakes result consumers when committed physics changes', () => {
    const port = new NativeOpticalPresentation();
    const previous = observation('previous');
    const next = observation('next');
    port.setObservation(previous);
    const all = vi.fn();
    const confirmed = vi.fn(() => port.getCommittedSnapshot());
    port.subscribe(all);
    const unsubscribe = port.subscribeCommitted(confirmed);
    port.setPreparation({ token: 'next', assets: new Map([['red', 'lit']]) });
    port.setRollback(previous.ledAssets);
    port.setObservation(next, true);
    expect(port.getObservationSnapshot()).toBe(next);
    expect(port.getCommittedSnapshot()).toBe(previous);
    expect(confirmed).not.toHaveBeenCalled();
    port.commit(next);
    expect(all).toHaveBeenCalledTimes(4);
    expect(confirmed).toHaveReturnedWith(next);
    const stale = observation('stale');
    port.setObservation(stale, true);
    port.setObservation(next);
    port.commit(stale);
    expect(confirmed).toHaveBeenCalledTimes(1);
    port.setObservation(null);
    expect(confirmed).toHaveBeenCalledTimes(2);
    expect(confirmed).toHaveLastReturnedWith(null);
    unsubscribe();
    port.setObservation(previous);
    expect(confirmed).toHaveBeenCalledTimes(2);
  });
  it('only publishes the replacement if a layout observer invalidates the first commit', () => {
    const port = new NativeOpticalPresentation();
    const first = observation('first');
    const replacement = observation('replacement');
    const seen: (NativeOpticalObservation | null)[] = [];
    port.subscribeCommitted(() => seen.push(port.getCommittedSnapshot()));
    port.subscribe(() => {
      if (port.getCommittedSnapshot() === first) port.setObservation(replacement);
    });
    port.setObservation(first);
    expect(seen).toEqual([replacement]);
  });
  it('waits for every native LED and Arduino layout in the identical vector snapshot', () => {
    const port = new NativeOpticalPresentation(),
      ack = vi.fn();
    port.setBarrier(ack);
    port.setObservation(observation(), true);
    const snapshot = port.getSnapshot();
    port.rendered('red', snapshot);
    port.afterLayout(snapshot);
    expect(ack).not.toHaveBeenCalled();
    port.rendered('green', snapshot);
    port.afterLayout(snapshot);
    expect(ack).not.toHaveBeenCalled();
    port.rendered('uno', snapshot);
    port.afterLayout(snapshot);
    expect(ack).toHaveBeenCalledWith(snapshot);
  });
  it('rejects stale snapshots, disposed render receipts and stale proposed commits', () => {
    const port = new NativeOpticalPresentation(),
      ack = vi.fn(),
      old = observation();
    port.setBarrier(ack);
    port.setObservation(old, true);
    const before = port.getSnapshot();
    const cleanup = port.rendered('red', before);
    port.rendered('green', before);
    port.rendered('uno', before);
    cleanup();
    port.afterLayout(before);
    expect(ack).not.toHaveBeenCalled();
    port.setObservation(observation('new'), true);
    port.rendered('red', before);
    port.afterLayout(before);
    port.commit(old);
    expect(ack).not.toHaveBeenCalled();
    expect(port.getSnapshot().committed).toBeNull();
  });
  it('keeps the exact previous committed result through rollback and unmount ownership cleanup', () => {
    const port = new NativeOpticalPresentation(),
      old = observation(),
      next = observation('next'),
      ack = vi.fn();
    port.setObservation(old);
    port.setRollback(old.ledAssets);
    port.setObservation(next, true);
    expect(port.getSnapshot().committed).toBe(old);
    port.setObservation(old);
    port.setRollback(null);
    expect(port.getSnapshot().observation).toBe(old);
    port.setBarrier(ack);
    port.setBarrier(null);
    const snapshot = port.getSnapshot();
    for (const id of ['red', 'green', 'uno']) port.rendered(id, snapshot);
    port.afterLayout(snapshot);
    expect(ack).not.toHaveBeenCalled();
  });
});

describe('speculative LED warmup', () => {
  function fixture() {
    const port = new NativeOpticalPresentation();
    const current = vi.fn(() => true);
    const resident = vi.fn((asset: string) => asset === 'red-lit');
    const lease = (componentId: string) => ({
      token: 'dark',
      componentId,
      asset: 'off',
      href: 'off',
      status: 'ready' as const,
      element: document.createElementNS('http://www.w3.org/2000/svg', 'image'),
      bindingRevision: 1,
      isCurrent: current,
      isActive: () => true,
      isResident: componentId === 'red' ? resident : () => false,
    });
    const ledAssets = new Map([
      ['red', lease('red')],
      ['green', lease('green')],
    ]);
    const dark = { ...observation('dark'), ledAssets };
    port.setObservation(dark, true);
    port.commit(dark);
    const assets = new Map([
      ['red', 'red-lit'],
      ['green', 'off'],
    ]);
    return { port, current, resident, assets, dark };
  }

  it('skips an entirely resident warmup without notifying layout or reusing its display lease', () => {
    const { port, assets, dark, resident } = fixture();
    const notify = vi.fn();
    port.subscribe(notify);
    const before = port.getSnapshot();
    port.setPreparation({ token: 'native:1:1', assets });
    expect(port.getSnapshot()).toBe(before);
    expect(resident).toHaveBeenCalledExactlyOnceWith('red-lit');
    expect(notify).not.toHaveBeenCalled();
    for (const token of ['preflight:1', 'display:1']) {
      const request = { token, assets };
      port.setPreparation(request);
      expect(port.getSnapshot().preparation).toBe(request);
      expect(port.getSnapshot().committed).toBe(dark);
    }
    expect(notify).toHaveBeenCalledTimes(2);
    expect(resident).toHaveBeenCalledTimes(1);
  });

  it('retires a pending warmup even when its replacement is already loaded', () => {
    const { port, assets } = fixture();
    const previous = { token: 'native:1:1', assets: new Map(assets).set('green', 'green-lit') };
    port.setPreparation(previous);
    expect(port.getSnapshot().preparation).toBe(previous);
    const next = { token: 'native:1:2', assets };
    port.setPreparation(next);
    expect(port.getSnapshot().preparation).toBe(next);
  });

  it.each(['cold sibling', 'expired', 'reset', 'proposal', 'rollback'] as const)(
    'keeps the complete warmup request for %s',
    (condition) => {
      const { port, current, assets, dark } = fixture();
      if (condition === 'cold sibling') assets.set('green', 'red-lit');
      if (condition === 'expired') current.mockReturnValue(false);
      if (condition === 'reset') port.setObservation(null);
      if (condition === 'proposal') port.setObservation(observation('next'), true);
      if (condition === 'rollback') port.setRollback(dark.ledAssets);
      const request = { token: 'native:1:2', assets };
      port.setPreparation(request);
      expect(port.getSnapshot().preparation).toBe(request);
    },
  );
});

describe('mounted vector render witness', () => {
  function mounted(token = 'one') {
    const previous = observation(token);
    const active = vi.fn(() => true);
    const lease = { isCurrent: () => true, isActive: active };
    const ledAssets = new Map([
      ['red', lease],
      ['green', lease],
    ]) as unknown as NativeOpticalObservation['ledAssets'];
    return { value: { ...previous, ledAssets }, active };
  }

  it('only yields a fully mounted dark origin before a render opportunity', () => {
    const port = new NativeOpticalPresentation();
    const { value, active } = mounted();
    const frame = {
      ...value.frame,
      atMicroseconds: 0,
      brightness: new Map([
        ['red', 0],
        ['green', 0],
      ]),
      arduinoLStates: new Map([['uno', false]]),
    };
    const origin = { ...value, frame };
    port.setObservation(origin, true);
    expect(port.hasMountedDarkOrigin()).toBe(false);
    port.commit(origin);
    expect(port.hasMountedDarkOrigin()).toBe(true);
    expect(port.hasRenderWitness()).toBe(false);
    active.mockReturnValue(false);
    expect(port.hasMountedDarkOrigin()).toBe(false);
    active.mockReturnValue(true);
    for (const change of [
      { atMicroseconds: 1 },
      { brightness: value.frame.brightness },
      { arduinoLStates: value.frame.arduinoLStates },
      { arduinoLStates: new Map<string, boolean>() },
      { brightness: new Map([['green', 0]]) },
    ]) {
      port.setObservation({ ...origin, frame: { ...frame, ...change } });
      expect(port.hasMountedDarkOrigin()).toBe(false);
    }
    port.setObservation(null);
    expect(port.hasMountedDarkOrigin()).toBe(false);
  });

  it('requires a post-RAF task and the same active mounted vector', () => {
    vi.useFakeTimers();
    try {
      const port = new NativeOpticalPresentation();
      const { value, active } = mounted();
      port.setObservation(value, true);
      port.commit(value);
      const visible = vi.fn();
      port.witnessAfterAnimationFrame(undefined, undefined, visible);
      expect(visible).not.toHaveBeenCalled();
      expect(port.hasRenderWitness()).toBe(false);
      vi.advanceTimersByTime(0);
      expect(port.hasRenderWitness()).toBe(true);
      expect(visible).toHaveBeenCalledExactlyOnceWith(value.frame);
      port.witnessAfterAnimationFrame(undefined, undefined, visible);
      vi.advanceTimersByTime(0);
      expect(visible).toHaveBeenCalledTimes(1);
      port.setObservation({ ...value, frame: { ...value.frame, atMicroseconds: 2000 } });
      expect(port.hasRenderWitness()).toBe(true);
      active.mockReturnValue(false);
      expect(port.hasRenderWitness()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['hidden', 'replacement', 'unmount', 'stop'] as const)(
    'retires the pending witness across %s',
    (change) => {
      vi.useFakeTimers();
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      try {
        const port = new NativeOpticalPresentation();
        const { value } = mounted();
        port.setObservation(value, true);
        port.commit(value);
        const visible = vi.fn();
        port.witnessAfterAnimationFrame(undefined, undefined, visible);
        port.witnessAfterAnimationFrame(undefined, undefined, visible);
        expect(vi.getTimerCount()).toBe(1);
        if (change === 'hidden') visibility.mockReturnValue('hidden');
        if (change === 'replacement') {
          const next = mounted('new').value;
          port.setObservation(next, true);
          port.commit(next);
        }
        if (change === 'unmount') port.setBarrier(null);
        if (change === 'stop') port.setObservation(null);
        vi.advanceTimersByTime(0);
        visibility.mockReturnValue('visible');
        expect(visible).not.toHaveBeenCalled();
        expect(port.hasRenderWitness()).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        visibility.mockRestore();
        vi.useRealTimers();
      }
    },
  );
  it('runs one queued retry after other render tasks and cancels it on reset', () => {
    vi.useFakeTimers();
    try {
      const port = new NativeOpticalPresentation();
      const { value } = mounted();
      const retry = vi.fn();
      port.setObservation(value, true);
      port.commit(value);
      port.witnessAfterAnimationFrame(retry, () => true);
      vi.advanceTimersByTime(0);
      expect(port.hasRenderWitness()).toBe(true);
      expect(retry).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);
      port.setObservation(null);
      vi.runOnlyPendingTimers();
      expect(retry).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
