import { useId, useLayoutEffect, useRef } from 'react';
import { Plane, Raycaster, Vector2, Vector3 } from 'three';
import {
  bodyExtents,
  type RoboticsObjectKey,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import type { FieldViewportControls, FieldView } from './RobotFieldSpatialView';
import { fieldAngles, type FieldAngles } from './RobotObjectInspector';
import { relativeFieldTurn } from './StudioPanels';
import { gripCenter, gripRadius, nearestRing, type HandleFrame } from './studio-field-handles';

const axes = ['X', 'Y', 'Z'] as const;
type Axis = (typeof axes)[number];
const normals = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
const degree = Math.PI / 180;

function turnTarget({ field }: RoboticsWorldDocument, key: RoboticsObjectKey) {
  const item =
    field.balls.find((ball) => 'ball:' + ball.id === key) ??
    field.bodies?.find((body) => 'body:' + body.id === key) ??
    field.obstacles.find((wall) => 'wall:' + wall.id === key);
  if (!item || item.editLocked) return;
  const height =
    'kind' in item
      ? item.heightMeters
      : 'radiusMeters' in item
        ? 0
        : (item.verticalHeightMeters ?? 0.1);
  // The reference uses the world bounds of the oriented box around each
  // object. A ball is the one shape whose bounds never change with rotation.
  const box =
    'radiusMeters' in item && !('kind' in item)
      ? null
      : {
          kind: 'box' as const,
          headingRadians: item.headingRadians ?? 0,
          heightMeters: height,
          widthMeters: 'radiusMeters' in item ? item.radiusMeters * 2 : item.widthMeters,
          depthMeters:
            'radiusMeters' in item
              ? item.radiusMeters * 2
              : 'kind' in item
                ? item.depthMeters
                : item.heightMeters,
        };
  return {
    height,
    box,
    radius: 'radiusMeters' in item ? item.radiusMeters : 0,
    angles: fieldAngles(item),
  };
}

function ringsAt(frame: HandleFrame, target: NonNullable<ReturnType<typeof turnTarget>>) {
  const { root, camera, width, height } = frame;
  // A ball's scene root is its centre. Boxes, cans and obstacles have a local base origin.
  const center = gripCenter(root, [0, 0, target.height]);
  const clip = center.clone().project(camera);
  if (!(width > 0 && height > 0 && Math.abs(clip.z) <= 1)) return;
  const pixel = clip.clone();
  pixel.x += 2 / width;
  const scale = pixel.unproject(camera).distanceTo(center);
  if (!(scale > 0)) return;
  const bounds = target.box ? bodyExtents(target.box, root.quaternion.toArray()) : null;
  const half = bounds ? Math.max(bounds.x, bounds.y, bounds.z) : target.radius;
  const worldRadius = Math.max(half, 0.025) * 1.33 + gripRadius(frame, center);
  const radius = worldRadius / scale;
  const screen = (p: Vector3) => new Vector2(((1 + p.x) * width) / 2, ((1 - p.y) * height) / 2);
  const project = (v: Vector3) => screen(v.project(camera));
  const curves = axes.map((_, i) => {
    const u = normals[(i + 1) % 3],
      v = normals[(i + 2) % 3];
    return Array.from({ length: 65 }, (_, n) => {
      const t = (n * Math.PI) / 32;
      const p = center
        .clone()
        .addScaledVector(u, Math.cos(t) * worldRadius)
        .addScaledVector(v, Math.sin(t) * worldRadius)
        .project(camera);
      return Math.abs(p.z) <= 1 ? screen(p) : null;
    });
  });
  return { center, origin: screen(clip), radius, scale, project, frame, curves };
}

type Rings = NonNullable<ReturnType<typeof ringsAt>>;

function drawRings(rings: Rings, paths: SVGPathElement[]) {
  rings.curves.forEach((curve, i) => {
    let d = '';
    curve.forEach((p, index) => {
      if (p) d += (curve[index - 1] ? 'L' : 'M') + p.x.toFixed(2) + ',' + p.y.toFixed(2);
    });
    const ink = paths[2 * i];
    ink.setAttribute('d', d);
    ink.style.strokeWidth = Math.max(1.5, rings.radius * 0.05) + 'px';
    paths[2 * i + 1].setAttribute('d', d);
  });
}

function screenPoint({ frame: { width, height } }: Rings, rect: DOMRect, e: PointerEvent) {
  return new Vector2(
    ((e.clientX - rect.left) * width) / rect.width,
    ((e.clientY - rect.top) * height) / rect.height,
  );
}

// Measure against the original world plane for the entire drag. When viewed
// edge-on, use the tangent on the near side instead of an unstable ray hit.
function dragAngle(rings: Rings, axis: Axis, rect: DOMRect, start: PointerEvent) {
  const {
    center,
    origin,
    radius,
    scale,
    project,
    frame: { camera, width, height },
  } = rings;
  const normal = normals[axes.indexOf(axis)];
  const caster = new Raycaster();
  const frozen = camera.clone();
  const ray = (point: Vector2) => {
    caster.setFromCamera(
      new Vector2((2 * point.x) / width - 1, 1 - (2 * point.y) / height),
      frozen,
    );
    return caster.ray;
  };
  const screen = (e: PointerEvent) => screenPoint(rings, rect, e);
  const toward = ray(origin).direction.clone().negate();
  const down = screen(start);
  if (Math.abs(toward.dot(normal)) < 0.22) {
    const tangent = project(center.clone().addScaledVector(normal.clone().cross(toward), scale))
      .sub(origin)
      .normalize();
    return (e: PointerEvent) => screen(e).sub(down).dot(tangent) / Math.max(32, radius);
  }
  const plane = new Plane().setFromNormalAndCoplanarPoint(normal, center);
  const hit = (point: Vector2) => ray(point).intersectPlane(plane, new Vector3())?.sub(center);
  let previous = hit(down);
  let angle = 0;
  return (e: PointerEvent) => {
    const p = screen(e);
    const next = hit(p);
    if (!next || p.distanceTo(origin) < Math.min(10, radius * 0.2)) return angle;
    if (previous) angle += Math.atan2(normal.dot(previous.clone().cross(next)), previous.dot(next));
    previous = next;
    return angle;
  };
}

export function StudioTurnHandles({
  world,
  selection,
  view,
  controls,
  onPreview,
  onCommit,
  onAngle,
}: {
  world: RoboticsWorldDocument;
  selection: RoboticsObjectKey;
  view: FieldView;
  controls: FieldViewportControls | null;
  onPreview: (angles: FieldAngles | null) => void;
  onCommit: (angles: FieldAngles) => boolean;
  onAngle: (radians: number | undefined) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const clipId = useId();
  const callbacks = useRef({ onPreview, onCommit, onAngle });
  callbacks.current = { onPreview, onCommit, onAngle };
  useLayoutEffect(() => {
    const host = panel.current;
    const target = turnTarget(world, selection);
    if (!host) return;
    if (!target || !controls?.attachHandles) {
      host.hidden = true;
      return;
    }
    const buttons = Array.from(host.querySelectorAll('button'));
    const paths = Array.from(host.querySelectorAll<SVGPathElement>('g > path'));
    let rings: Rings | undefined;
    let drag: {
      id: number;
      axis: Axis;
      angle: (event: PointerEvent) => number;
      last: number;
      button: HTMLButtonElement;
    } | null = null;
    const binding = controls.attachHandles(selection, {
      draw(frame) {
        // Keep the original drag plane, but redraw around the current support
        // height and bounds as a tilted object turns in place.
        if (!frame && drag) return;
        rings = frame ? ringsAt(frame, target) : undefined;
        host.hidden = !rings;
        if (rings) {
          drawRings(rings, paths);
          // A ring viewed edge-on crosses the centre of the object.
          // Leave its normal planar rotation gesture reachable, also by touch.
          const { x, y } = rings.origin;
          const r = Math.max(2, Math.min(16, rings.radius * 0.44));
          const { width, height } = rings.frame;
          host
            .querySelector('clipPath path')!
            .setAttribute(
              'd',
              `M0 0H${width}V${height}H0Z M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`,
            );
        }
      },
      cancel,
    });
    function cancel() {
      if (!drag) return;
      const { id, button } = drag;
      drag = null;
      delete host!.dataset.dragging;
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
      callbacks.current.onPreview(null);
      callbacks.current.onAngle(undefined);
    }
    function down(e: PointerEvent) {
      if (!rings || drag || !e.isPrimary || e.button !== 0) return;
      const rect = host!.getBoundingClientRect();
      const axis = axes[nearestRing(screenPoint(rings, rect, e), rings.curves)];
      if (!axis) return;
      e.preventDefault();
      e.stopPropagation();
      const button = buttons[axes.indexOf(axis)];
      binding.begin();
      button.focus({ preventScroll: true });
      button.setPointerCapture(e.pointerId);
      host!.dataset.dragging = axis;
      drag = {
        axis,
        button,
        id: e.pointerId,
        last: 0,
        angle: dragAngle(rings, axis, rect, e),
      };
      callbacks.current.onAngle(0);
    }
    function delta(e: PointerEvent) {
      const raw = drag!.angle(e);
      const step = (e.shiftKey ? 90 : 15) * degree;
      return e.altKey ? raw : Math.round(raw / step) * step;
    }
    function move(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return;
      const angle = delta(e);
      if (!Number.isFinite(angle) || angle === drag.last) return;
      drag.last = angle;
      callbacks.current.onAngle(angle);
      callbacks.current.onPreview(relativeFieldTurn(target!.angles, drag.axis, angle));
    }
    function up(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return;
      const { axis } = drag;
      const angle = delta(e);
      cancel();
      if (Number.isFinite(angle) && Math.abs(Math.sin(angle / 2)) > 1e-8)
        callbacks.current.onCommit(relativeFieldTurn(target!.angles, axis, angle));
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape' && drag) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        return;
      }
      const axis = axes[buttons.indexOf(e.target as HTMLButtonElement)];
      if (
        !axis ||
        drag ||
        !rings ||
        !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      const sign = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1;
      const step = e.altKey ? 1 : e.shiftKey ? 90 : 15;
      callbacks.current.onCommit(relativeFieldTurn(target!.angles, axis, sign * step * degree));
    }
    function click(e: MouseEvent) {
      // Screen readers and Space/Enter activate the focused axis without a drag.
      const axis = axes[buttons.indexOf(e.target as HTMLButtonElement)];
      if (axis && rings && !drag && e.detail === 0)
        callbacks.current.onCommit(relativeFieldTurn(target!.angles, axis, Math.PI / 2));
    }
    function lost(e: PointerEvent) {
      if (drag?.id === e.pointerId && e.target === drag.button) cancel();
    }
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    window.addEventListener('blur', cancel, options);
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (drag && drag.id !== e.pointerId) cancel();
      },
      { ...options, capture: true },
    );
    host.addEventListener('pointerdown', down, options);
    host.addEventListener('pointermove', move, options);
    host.addEventListener('pointerup', up, options);
    host.addEventListener('pointercancel', cancel, options);
    host.addEventListener('lostpointercapture', lost, options);
    host.addEventListener('click', click, options);
    host.addEventListener('focusout', cancel, options);
    host.addEventListener('keydown', key, options);
    host.addEventListener('wheel', cancel, options);
    return () => {
      listeners.abort();
      cancel();
      binding.detach();
    };
  }, [world, selection, view, controls]);
  return (
    <div ref={panel} className="studio-turn-rings" role="group" aria-label="Поворот на поле" hidden>
      <svg aria-hidden="true">
        <defs>
          <clipPath id={clipId}>
            <path clipRule="evenodd" />
          </clipPath>
        </defs>
        {axes.map((axis) => (
          <g key={axis} data-turn-axis={axis} clipPath={`url(#${clipId})`}>
            <path />
            <path className="studio-turn-hit" />
          </g>
        ))}
      </svg>
      {axes.map((axis) => (
        <button
          type="button"
          key={axis}
          data-turn-axis={axis}
          aria-label={'Поворот вокруг оси ' + axis}
          title={
            'Вращайте вокруг ' +
            axis +
            ' перетаскиванием или стрелками · Shift 90°, Alt без привязки'
          }
        >
          {axis}
        </button>
      ))}
    </div>
  );
}
