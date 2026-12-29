/** A between-frame commit still needs the upcoming refresh. Count the
 * previous reserved slot just once. Sparse callbacks cannot establish a
 * complete phase, and a cold start also needs a recently observed refresh. */
export function filledOpticalPhase({
  first,
  refreshes,
  duration,
  frame,
  sinceCommit,
  visible,
  sinceRefresh,
}: {
  first: boolean;
  refreshes: number;
  duration: number;
  frame: number;
  sinceCommit: number;
  visible: number;
  sinceRefresh: number;
}) {
  if (refreshes < 3 || refreshes * frame < duration) return false;
  // With at least half the interval still available, mounting can overlap
  // that half without shortening the visible level by another refresh.
  if (!first) return sinceCommit + frame >= duration;
  const interval = Math.min(frame, (visible - sinceRefresh) / (refreshes - 1));
  return (
    sinceRefresh >= 0 && sinceRefresh < interval / 2 && visible + frame + interval / 2 >= duration
  );
}

export interface OpticalPulse {
  edge: number;
  wall: number;
  high: boolean;
  visible: number;
  duration: number;
  skew: number;
}

/** Measure the complete synchronous mount. HIGH and LOW can have different SVG costs. */
export class PulseLayout {
  last = 0;
  private high: number | null = null;
  private low: number | null = null;

  estimate(high: boolean) {
    return (high ? this.high : this.low) ?? this.last;
  }

  record(pulse: OpticalPulse | null, cost: number, frame: number) {
    if (!pulse?.duration) this.high = this.low = null;
    // Never use a pending asset or a paused tab as a mount estimate.
    if (!pulse || !(cost >= 0 && cost < frame)) return;
    this.last = cost;
    const previous = pulse.high ? this.high : this.low;
    const estimate = previous === null ? cost : (previous + 2 * cost) / 3;
    if (pulse.high) this.high = estimate;
    else this.low = estimate;
  }
}

/** Defer at most one refresh, only when it fits inside the phase deadline. */
export function shouldHoldPulse({
  last,
  next,
  betweenFrames,
  elapsedAck,
  previousCost,
  cost,
  lateness,
  frame,
}: {
  last: OpticalPulse;
  next: OpticalPulse;
  betweenFrames: boolean;
  elapsedAck: boolean;
  previousCost: number;
  cost: number;
  lateness: number;
  frame: number;
}) {
  // An early offer can occupy the main thread through the next MCU wake.
  // Declining the offer does not consume the next refresh. That refresh
  // still checks the full measured mount cost before holding a phase.
  const short = Math.max(last.duration, next.duration) < 1.5 * frame;
  const early = betweenFrames && !elapsedAck && short && next.visible < frame / 2;
  const reserve =
    !betweenFrames && elapsedAck && next.visible < frame ? Math.max(cost, frame / 2) : cost;
  // When each phase rounds to one refresh, the difference between
  // synchronous mount costs shortens one level and extends the other.
  // Account for both shifts, retaining half a frame of hysteresis.
  const loss = previousCost - cost;
  // A slow synchronous mount can leave the following refresh closer than
  // a frame. Share only the measured excess between the two refreshes,
  // bounded by both the saved work and the phase's remaining slack.
  const recovery =
    !betweenFrames && !elapsedAck && short
      ? Math.max(0, Math.min(loss, next.duration - frame, next.visible + previousCost - frame)) / 2
      : 0;
  const threshold =
    !betweenFrames && !elapsedAck && loss > 0 && short
      ? Math.max(frame / 2, frame - 2 * loss)
      : next.duration;
  return (
    next.visible > 0 &&
    next.visible + cost < next.duration &&
    next.visible + last.visible <= next.duration + last.duration &&
    lateness + (early ? 0 : reserve) < frame + recovery &&
    (last.high ? next.skew : -next.skew) + cost < -threshold
  );
}
