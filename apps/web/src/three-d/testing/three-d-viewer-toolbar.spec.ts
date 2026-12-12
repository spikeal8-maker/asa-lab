// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ThreeDDocument } from '@asa-lab/three-d/document';
import { ProjectPlaybackStage, ProjectPreviewDialog } from '../../modules/ProjectPlaybackStage';
import { ThreeDProjectViewer } from '../ThreeDProjectViewer';

const mounts = vi.fn();
const rotate = vi.fn();
vi.mock('../ThreeDPresentation', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    ThreeDPresentation: forwardRef(function TestScene({ onReady }: { onReady: () => void }, ref) {
      useImperativeHandle(ref, () => ({ rotate }));
      useEffect(() => {
        mounts();
        onReady();
      }, []);
      return createElement('canvas');
    }),
  };
});

let host: HTMLDivElement, root: Root;
const close = vi.fn();
function viewer() {
  return createElement(ProjectPlaybackStage, {
    children: createElement(ThreeDProjectViewer, {
      document: {} as ThreeDDocument,
      label: 'Модель',
      fallback: null,
    }),
  });
}
function showFullscreen(element: Element | null) {
  Object.defineProperty(document, 'fullscreenElement', { value: element, configurable: true });
  document.dispatchEvent(new Event('fullscreenchange'));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(document, 'fullscreenElement');
  host.remove();
  vi.unstubAllGlobals();
});
it('keeps controls beside the public scene when there is no dialog', async () => {
  await act(async () => root.render(viewer()));
  expect(host.querySelectorAll('.public-three-d-viewer > .public-three-d-tools')).toHaveLength(1);
});
it('shares the title row, returns controls to fullscreen and preserves the same camera and focus', async () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  await act(async () =>
    root.render(
      createElement(ProjectPreviewDialog, {
        title: 'Дом',
        onClose: close,
        children: viewer(),
      }),
    ),
  );
  const dialog = document.querySelector('[role=dialog]')!;
  const scene = dialog.querySelector('.public-three-d-viewer')!;
  const canvas = scene.querySelector('canvas');
  const tools = () => dialog.querySelector('header .public-three-d-tools');
  expect(document.activeElement).toBe(dialog.querySelector('.work-preview-close'));
  expect(tools()?.querySelectorAll('button')).toHaveLength(6);
  tools()?.querySelector<HTMLButtonElement>('[aria-label="Повернуть модель вправо"]')?.click();
  expect(rotate).toHaveBeenCalledWith(-12, 0);
  expect(scene.querySelector('.public-three-d-tools')).toBeNull();
  await act(async () => showFullscreen(scene));
  expect(tools()).toBeNull();
  expect(scene.querySelector('button[aria-label="Выйти из полного экрана"]')).toBe(
    document.activeElement,
  );
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(close).not.toHaveBeenCalled();
  await act(async () => showFullscreen(null));
  expect(tools()?.querySelector('button[title="На весь экран"]')).toBe(document.activeElement);
  expect(scene.querySelector('canvas')).toBe(canvas);
  expect(mounts).toHaveBeenCalledOnce();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(close).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  expect(document.activeElement).toBe(opener);
  opener.remove();
});
