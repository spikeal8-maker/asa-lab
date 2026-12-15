import { WebGLRenderer } from 'three';
import { StudioCpuRenderer } from './studio-cpu-renderer';

export { StudioCpuRenderer };
export type StudioRenderer = WebGLRenderer | StudioCpuRenderer;

// A canvas cannot switch context types. Probe the actual target once and
// give Three that context. A lost WebGL canvas is replaced by the React host.
export function studioRenderer(
  canvas: HTMLCanvasElement,
  { alpha = false, software = false, lowPower = false } = {},
): StudioRenderer {
  if (software || canvas.dataset?.studioRenderer === 'cpu')
    return new StudioCpuRenderer(canvas, alpha);
  const options = {
    canvas,
    alpha,
    antialias: true,
    ...(lowPower ? { powerPreference: 'low-power' as const } : {}),
  };
  if (typeof CanvasRenderingContext2D !== 'undefined') {
    let context: WebGL2RenderingContext | null = null;
    try {
      context = canvas.getContext('webgl2', {
        alpha,
        antialias: true,
        powerPreference: options.powerPreference ?? 'default',
      });
    } catch {
      /* Context creation can also throw when acceleration is disabled. */
    }
    if (!context) return new StudioCpuRenderer(canvas, alpha);
    canvas.dataset.studioRenderer = 'webgl';
    return new WebGLRenderer({ ...options, context });
  }
  return new WebGLRenderer(options);
}

export function contextLost(renderer: StudioRenderer) {
  return !(renderer instanceof StudioCpuRenderer) && !!renderer.getContext?.().isContextLost();
}
