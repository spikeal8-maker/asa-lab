export interface OpticalPulse {
  edge: number;
  wall: number;
  high: boolean;
  visible: number;
  duration: number;
  skew: number;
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
  const threshold =
    !betweenFrames && !elapsedAck && loss > 0 && short
      ? Math.max(frame / 2, frame - 2 * loss)
      : next.duration;
  return (
    next.visible > 0 &&
    next.visible + cost < next.duration &&
    next.visible + last.visible <= next.duration + last.duration &&
    lateness + (early ? 0 : reserve) < frame &&
    (last.high ? next.skew : -next.skew) + cost < -threshold
  );
}
