import { Vector2 } from 'three';
import { useLayoutEffect, useRef } from 'react';
import { parseRoboticsWorldDocument } from './world';
import type { RoboticsObjectKey, RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import type { FieldViewportControls, FieldView } from './RobotFieldSpatialView';
import {
  axisCoordinate,
  fieldCardCorner,
  fieldGrips,
  fieldResizeTarget,
  gripAxis,
  gripCenter,
  gripPositions,
  resizeFromFace,
  type FieldGrip,
  type FieldResize,
  type HandleFrame,
} from './studio-field-handles';

/** Screen-space controls use the exact camera that just rendered the field.
 * No React tree updates or re-creation of the scene during a resize. */
export function StudioFieldHandles({
  world,
  selection,
  view,
  controls,
  snap,
  commit,
}: {
  world: RoboticsWorldDocument;
  selection: RoboticsObjectKey;
  view: FieldView;
  controls: FieldViewportControls | null;
  snap: boolean;
  commit: (world: RoboticsWorldDocument) => boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef(commit);
  latest.current = commit;
  useLayoutEffect(() => {
    const target = fieldResizeTarget(world, selection);
    const host = panel.current;
    if (!host || !controls?.attachHandles) return;
    const card = host.parentElement?.querySelector<HTMLElement>(
      ':scope > .studio-object-card:not(.studio-more-card)',
    );
    const buttons = Array.from(host.querySelectorAll('button'));
    const output = host.querySelector('output')!;
    const touch = window.matchMedia?.('(any-pointer: coarse)').matches ?? false;
    let frame: HandleFrame | null = null;
    let pending = 0;
    let drag: {
      id: number;
      grip: FieldGrip;
      element: HTMLButtonElement;
      origin: number;
      rect: DOMRect;
      center: ReturnType<typeof gripCenter>;
      axis: ReturnType<typeof gripAxis>;
      camera: HandleFrame['camera'];
      startX: number;
      startY: number;
    } | null = null;

    const binding = controls.attachHandles(selection, {
      draw(next) {
        frame = next;
        host.hidden = !next || !target;
        if (!next) return;
        const positions = target ? gripPositions(next, target.size, touch) : [];
        if (card && !drag && !card.contains(document.activeElement)) {
          const points = positions.flatMap((pos) => (pos ? [pos.point] : []));
          const center = (
            target ? gripCenter(next.root, target.size) : next.root.position.clone()
          ).project(next.camera);
          points.push(
            new Vector2(((1 + center.x) * next.width) / 2, ((1 - center.y) * next.height) / 2),
          );
          const corner = fieldCardCorner(
            next.width,
            next.height,
            card.offsetWidth,
            card.offsetHeight,
            points,
            card.dataset.corner,
          );
          if (corner !== card.dataset.corner) card.dataset.corner = corner;
        }
        if (!target) return;
        buttons.forEach((element, index) => {
          const pos = positions[index];
          element.hidden = !pos && element !== drag?.element;
          if (!pos) return;
          element.style.left = pos.point.x + 'px';
          element.style.top = pos.point.y + 'px';
          element.style.cursor = pos.cursor;
          if (element === drag?.element) {
            output.style.left = Math.max(50, Math.min(next.width - 50, pos.point.x)) + 'px';
            output.style.top = (pos.point.y < 62 ? pos.point.y + 30 : pos.point.y - 56) + 'px';
          }
        });
      },
      cancel,
    });
    function cancel() {
      if (!drag) return;
      const { element, id } = drag;
      drag = null;
      window.cancelAnimationFrame(pending);
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
      delete host!.dataset.dragging;
      delete element.dataset.active;
      output.hidden = true;
      binding.preview(null);
    }
    function down(e: PointerEvent) {
      if (!target || !frame || !e.isPrimary || e.button !== 0 || drag) return;
      const element = e.target as HTMLButtonElement;
      const grip = fieldGrips[buttons.indexOf(element)];
      if (!grip) return;
      const rect = host!.getBoundingClientRect();
      const center = gripCenter(frame.root, target!.size);
      const axis = gripAxis(grip, frame.root.quaternion);
      const camera = frame.camera.clone();
      const origin = axisCoordinate(camera, rect, center, axis, e.clientX, e.clientY);
      if (origin === null) return;
      e.stopPropagation();
      e.preventDefault();
      element.setPointerCapture(e.pointerId);
      element.focus({ preventScroll: true });
      drag = {
        id: e.pointerId,
        grip,
        element,
        rect,
        center,
        axis,
        camera,
        origin,
        startX: e.clientX,
        startY: e.clientY,
      };
      element.dataset.active = 'true';
      host!.dataset.dragging = 'true';
    }
    function candidate(e: PointerEvent): FieldResize | null {
      if (!drag || Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 2) return null;
      const { camera, rect, center, axis, origin, grip } = drag;
      const point = axisCoordinate(camera, rect, center, axis, e.clientX, e.clientY);
      return point === null
        ? null
        : resizeFromFace(target!, grip, point - origin, snap && !e.altKey);
    }
    function move(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return;
      window.cancelAnimationFrame(pending);
      pending = window.requestAnimationFrame(() => {
        if (!drag) return;
        const next = candidate(e);
        const valid = !next || parseRoboticsWorldDocument(next.world).ok;
        const size = (next?.size ?? target!.size)[drag.grip.axis];
        output.textContent =
          (size * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' см';
        output.hidden = false;
        output.dataset.invalid = String(!valid);
        binding.preview(valid ? next : null);
      });
    }
    function up(e: PointerEvent) {
      if (drag?.id !== e.pointerId) return;
      const next = candidate(e);
      cancel();
      if (next) latest.current(next.world);
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape' && drag) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        return;
      }
      const grip = fieldGrips[buttons.indexOf(e.target as HTMLButtonElement)];
      if (drag || !grip || !['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].includes(e.key))
        return;
      e.preventDefault();
      e.stopPropagation();
      const increase = e.key === 'ArrowRight' || e.key === 'ArrowUp';
      const next = resizeFromFace(
        target!,
        grip,
        (increase ? 1 : -1) * (e.altKey ? 0.001 : 0.01),
        false,
      );
      if (next) latest.current(next.world);
    }
    function another(e: PointerEvent) {
      if (drag && drag.id !== e.pointerId) cancel();
    }
    if (!target)
      return () => {
        if (card) delete card.dataset.corner;
        binding.detach();
      };
    host.addEventListener('pointerdown', down);
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerup', up);
    host.addEventListener('pointercancel', cancel);
    host.addEventListener('lostpointercapture', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', another, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('wheel', cancel, true);
    return () => {
      cancel();
      host.hidden = true;
      if (card) delete card.dataset.corner;
      binding.detach();
      host.removeEventListener('pointerdown', down);
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerup', up);
      host.removeEventListener('pointercancel', cancel);
      host.removeEventListener('lostpointercapture', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', another, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('wheel', cancel, true);
    };
  }, [world, selection, view, controls, snap]);

  return (
    <div
      ref={panel}
      className="studio-field-grips"
      role="group"
      aria-label="Изменить размер на поле"
      hidden
    >
      {fieldGrips.map(({ label, axis, sign }) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          title={label + ' · тяните за маркер или изменяйте стрелками'}
          data-studio-grip={['x', 'y', 'z'][axis] + (sign > 0 ? '+' : '-')}
          hidden
        />
      ))}
      <output hidden />
    </div>
  );
}
