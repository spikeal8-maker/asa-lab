import { useEffect, useRef, useState } from 'react';
import {
  AmbientLight,
  Box3,
  DirectionalLight,
  Group,
  LoadingManager,
  Mesh,
  PerspectiveCamera,
  Scene,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export async function readGlb(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
    redirect: 'error',
  });
  if (!response.ok || !response.body) throw Error('GLB_FETCH');
  const max = 96 * 1024 * 1024;
  const declared = Number(response.headers.get('content-length'));
  const reader = response.body.getReader();
  let size = 0;
  // Allocate once for ordinary CDN responses. Chunked and compressed responses
  // must still obey the limit on decoded bytes, regardless of the headers.
  let bytes = new Uint8Array(0);
  try {
    if (declared > max) throw Error('GLB_SIZE');
    if (Number.isSafeInteger(declared) && declared > 0) bytes = new Uint8Array(declared);
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      const end = size + result.value.length;
      if (end > max) throw Error('GLB_SIZE');
      if (end > bytes.length) {
        const next = new Uint8Array(Math.min(max, Math.max(end, bytes.length * 2, 65536)));
        next.set(bytes.subarray(0, size));
        bytes = next;
      }
      bytes.set(result.value, size);
      size = end;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (size !== bytes.length) bytes = bytes.slice(0, size);
  const view = new DataView(bytes.buffer);
  if (
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== size ||
    view.getUint32(16, true) !== 0x4e4f534a
  )
    throw Error('GLB_HEADER');
  const header = view.getUint32(12, true);
  if (header > 2 * 1024 * 1024 || header + 20 >= size) throw Error('GLB_JSON');
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + header)));
  // Only the embedded binary chunk may supply geometry or textures.
  if (
    json.buffers?.length !== 1 ||
    json.buffers[0].uri !== undefined ||
    json.images?.some((i: { uri?: unknown }) => i.uri !== undefined) ||
    json.nodes?.length > 5000 ||
    json.accessors?.some((a: { count: number }) => a.count > 6000000)
  )
    throw Error('GLB_EXTERNAL');
  const manager = new LoadingManager();
  manager.setURLModifier((path) => {
    if (!path.startsWith('blob:')) throw Error('GLB_EXTERNAL');
    return path;
  });
  return (await new GLTFLoader(manager).parseAsync(bytes.buffer, '')).scene;
}
function release(group: Group) {
  group.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.geometry.dispose();
    for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
      for (const map of Object.values(material)) if (map instanceof Texture) map.dispose();
      material.dispose();
    }
  });
}

export default function AiMediaModelViewer({
  url,
  preview,
  initialOpen = false,
}: {
  initialOpen?: boolean;
  url: string;
  preview: string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>(
    initialOpen ? 'loading' : 'idle',
  );
  const [tooLarge, setTooLarge] = useState(false);
  const open = state === 'loading' || state === 'ready';
  useEffect(() => {
    const slot = host.current;
    if (!slot || !open) return;
    const controller = new AbortController();
    let dispose = () => {};
    async function show(target: HTMLDivElement) {
      const group = await readGlb(url, controller.signal);
      if (controller.signal.aborted) {
        release(group);
        return;
      }
      dispose = () => release(group);
      const renderer = new WebGLRenderer({ antialias: true, alpha: true });
      const scene = new Scene();
      const camera = new PerspectiveCamera(38, 1, 0.01, 100);
      const controls = new OrbitControls(camera, renderer.domElement);
      const bounds = new Box3().setFromObject(group);
      group.position.sub(bounds.getCenter(new Vector3()));
      const root = new Group();
      root.add(group);
      root.scale.setScalar(2 / (bounds.getSize(new Vector3()).length() || 1));
      const light = new DirectionalLight(0xffffff, 2.6);
      light.position.set(3, 5, 4);
      scene.add(root, light, new AmbientLight(0xffffff, 1.8));
      camera.position.set(1.8, 1.3, 2.6);
      controls.minDistance = 1.2;
      controls.maxDistance = 12;
      controls.enablePan = false;
      controls.update();
      const render = () => renderer.render(scene, camera);
      const resize = () => {
        const { clientWidth: w, clientHeight: h } = target;
        if (!w || !h) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        render();
      };
      const observer = new ResizeObserver(resize);
      dispose = () => {
        observer.disconnect();
        controls.dispose();
        release(group);
        renderer.dispose();
        renderer.domElement.remove();
      };
      target.append(renderer.domElement);
      controls.addEventListener('change', render);
      observer.observe(target);
      resize();
      setState('ready');
    }
    void show(slot).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setTooLarge(error instanceof Error && error.message === 'GLB_SIZE');
      setState('failed');
    });
    return () => {
      controller.abort();
      dispose();
    };
  }, [url, open]);
  return (
    <div className="chat-media-mesh">
      {open ? (
        <div
          ref={host}
          role="img"
          aria-label="3D-модель. Перетаскивайте для поворота, используйте масштабирование для приближения."
        />
      ) : preview ? (
        <img src={preview} alt="Предпросмотр 3D-модели" referrerPolicy="no-referrer" />
      ) : null}
      {state === 'loading' ? (
        <span role="status" className="ai-mesh-loading">
          Загружаю 3D-модель…
        </span>
      ) : null}
      {state === 'idle' ? (
        <button type="button" onClick={() => setState('loading')}>
          Смотреть в 3D
        </button>
      ) : state === 'failed' ? (
        <>
          <p role="status">
            {tooLarge
              ? 'Модель больше 96 МиБ. Скачайте файл для просмотра.'
              : 'Встроенный просмотр недоступен. Откройте файл модели.'}
          </p>
          <button type="button" onClick={() => setState('loading')}>
            Повторить просмотр
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setState('idle')}>
          {state === 'loading' ? 'Отменить загрузку' : 'Свернуть 3D'}
        </button>
      )}
    </div>
  );
}
