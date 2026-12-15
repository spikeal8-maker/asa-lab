import { useLayoutEffect, useRef } from 'react';

// Presentation speed for the generic servo. The electrical model exposes
// pulse targets only, without torque, load or a measured shaft position.
export function stepServo(current: number, target: number, elapsedMs: number) {
  const limit = Math.min(50, Math.max(0, elapsedMs)) * 0.3;
  return current + Math.max(-limit, Math.min(limit, target - current));
}

export function servoVisualRotation(angleDegrees: number): number {
  const angle = Math.min(180, Math.max(0, Number.isFinite(angleDegrees) ? angleDegrees : 90));
  return angle - 90;
}

export function OwnerServoVisual({
  asset,
  width,
  height,
  angleDegrees,
  running = true,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly angleDegrees: number;
  readonly running?: boolean;
}): JSX.Element {
  const rotation = servoVisualRotation(angleDegrees);
  const horn = useRef<SVGUseElement>(null);
  const position = useRef(0);
  const lastFrame = useRef<number | null>(null);
  useLayoutEffect(() => {
    const node = horn.current;
    if (!node || !running || typeof requestAnimationFrame !== 'function') {
      position.current = rotation;
      lastFrame.current = null;
      return;
    }
    // The SVG attribute holds the destination. During travel only this use
    // element is animated, without reconciling the editor or rewriting the SVG.
    // Frequent pulse updates may arrive faster than paint. Keep the time
    // already spent travelling instead of restarting at each new target.
    let frame = 0;
    function draw(now: number) {
      const stamp = lastFrame.current ?? now;
      position.current = stepServo(position.current, rotation, now - stamp);
      lastFrame.current = Math.max(stamp, now);
      if (Math.abs(position.current - rotation) < 0.001) {
        position.current = rotation;
        lastFrame.current = null;
        node?.style.removeProperty('transform');
        return;
      }
      node?.style.setProperty(
        'transform',
        `translate(114.5px,314px) rotate(${position.current}deg) translate(-114.5px,-314px)`,
      );
      frame = requestAnimationFrame(draw);
    }
    draw(performance.now());
    return () => {
      cancelAnimationFrame(frame);
      node.style.removeProperty('transform');
    };
  }, [rotation, running]);
  return (
    <svg
      data-testid="servo-motor-runtime"
      data-servo-angle-degrees={angleDegrees}
      data-servo-visual-rotation={rotation}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 241 621"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      aria-hidden="true"
    >
      <use href={`${asset}#wires`} />
      <use href={`${asset}#connector`} />
      <use href={`${asset}#body`} />
      <use href={`${asset}#gears`} />
      <use
        ref={horn}
        data-testid="servo-motor-horn"
        href={`${asset}#horn`}
        transform={`rotate(${rotation} 114.5 314)`}
      />
    </svg>
  );
}
