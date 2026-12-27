// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type LessonBlock } from '../../api';
import { LessonBlockEditor, lessonBlocksValid } from '../../components/LessonBlockEditor';
import { LessonBlocks } from '../../components/LessonBlocks';
import { LocalLessonVideo, LessonVideoResumeContext } from '../../components/LessonVideo';
import { TaskBlocks } from '../../components/TaskBlocks';
import { installCourseEditorTestDom } from '../../components/course-editor-test-dom';
import {
  LESSON_VIDEO_EVENT,
  LessonVideoCoverage,
  lessonVideoSource,
  type LessonVideoProgress,
} from '../lesson-video';
import { checkTaskFile, checkTaskImage } from '../lesson-attachments';

const id = 'a123456789012345678901234567890b';
const rutube = 'https://rutube.ru/video/' + id + '/';
const vk = 'https://vkvideo.ru/video-12345_456789';
const movie: LessonBlock = { id: 'lesson-movie', type: 'file', url: rutube, label: 'Датчик света' };

describe('provider URL allowlist', () => {
  it('rebuilds embeds from known identifiers and drops unrelated parameters', () => {
    expect(lessonVideoSource(rutube + '?autoplay=1&redirect=evil')?.embed).toBe(
      'https://rutube.ru/play/embed/' + id,
    );
    expect(
      lessonVideoSource('https://www.rutube.ru/play/embed/' + id + '?p=abc123_abc123')?.embed,
    ).toBe('https://rutube.ru/play/embed/' + id + '?p=abc123_abc123');
    expect(lessonVideoSource(vk)?.embed).toBe(
      'https://vkvideo.ru/video_ext.php?oid=-12345&id=456789',
    );
    expect(
      lessonVideoSource('https://vk.com/video_ext.php?oid=1&id=23&hash=abcdefff&autoplay=1')?.embed,
    ).toBe('https://vkvideo.ru/video_ext.php?oid=1&id=23&hash=abcdefff');
  });

  it.each([
    rutube.replace('https:', 'http:'),
    rutube + 'other',
    rutube.replace('rutube.ru', 'rutube.ru.example.org'),
    'https://rutube.ru/video/123',
    'https://vk.com@rutube.ru/video/' + id,
    'https://vk.com/video-10_0',
    'https://vk.com/video_ext.php?oid=-1&id=5&id=4',
    'https://rutube.ru:8080/video/' + id,
    vk.replace('vkvideo.ru', 'example.org'),
    vk + '-other',
    'javascript:alert(1)',
    '<iframe src="' + vk + '"></iframe>',
  ])('rejects %s', (url) => expect(lessonVideoSource(url)).toBeNull());
});

describe('verified played seconds', () => {
  it('merges replays and ignores the gap when watching 0–4 and 8–10 minutes', () => {
    const tracker = new LessonVideoCoverage();
    let time = 0;
    for (const [start, end] of [
      [0, 240],
      [480, 600],
      [110, 135],
    ]) {
      for (let i = start; i <= end; i++) tracker.sample(i, 600, (time += 1000));
    }
    expect(tracker.snapshot()).toMatchObject({
      watchedSeconds: 360,
      positionSeconds: 135,
      ranges: [
        [0, 240],
        [480, 600],
      ],
    });
  });

  it('rounds only whole seconds contained within each contiguous interval, never across a seek', () => {
    const tracker = new LessonVideoCoverage();
    for (let i = 0; i <= 10; i++) tracker.sample(i * 0.25, 60.35, 250 * i);
    tracker.interrupt();
    tracker.sample(2.75, 60.35, 3000);
    tracker.sample(3.75, 60.35, 4000);
    tracker.sample(4.75, 60.35, 5000);
    expect(tracker.snapshot()).toEqual({
      durationSeconds: 60,
      watchedSeconds: 3,
      positionSeconds: 4,
      ranges: [
        [0, 2],
        [3, 4],
      ],
    });
    expect(tracker.sample(55, 60.35, 5100)).toBe(false);
    expect(tracker.sample(56, 60.35, 15000)).toBe(false);
    expect(tracker.sample(57, Number.POSITIVE_INFINITY, 16000)).toBe(false);
    expect(tracker.snapshot().watchedSeconds).toBe(3);
  });
});

describe('lesson video interaction', () => {
  let root: Root;
  let host: HTMLDivElement;
  let progress: LessonVideoProgress[];
  let restore: () => void;
  let clock = 0;
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
  beforeEach(() => {
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    restore = installCourseEditorTestDom();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    clock = 0;
    progress = [];
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    host.addEventListener(LESSON_VIDEO_EVENT, (event) =>
      progress.push((event as CustomEvent<LessonVideoProgress>).detail),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    restore();
    globals.IS_REACT_ACT_ENVIRONMENT = false;
  });
  function button(name: string, container: ParentNode = host) {
    const found = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(name),
    );
    if (!found) throw new Error('Missing ' + name);
    return found;
  }
  function send(
    type: string,
    data: unknown,
    origin = 'https://rutube.ru',
    source: Window | null = host.querySelector('iframe')!.contentWindow,
  ) {
    clock += 1_000;
    window.dispatchEvent(
      new MessageEvent('message', {
        origin,
        source,
        data: JSON.stringify({ type: 'player:' + type, data }),
      }),
    );
  }

  it('loads a saved RUTUBE file link on request only, checks sender and ignores ads, jumps and unrelated clips', async () => {
    await act(async () =>
      root.render(
        createElement(
          LessonVideoResumeContext.Provider,
          { value: { 'lesson-movie': { positionSeconds: 73 } } },
          createElement(LessonBlocks, { blocks: [movie] }),
        ),
      ),
    );
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.querySelector('a')?.href).toBe(rutube);
    await act(async () => button('Продолжить с 01:13').click());
    expect(host.querySelector('iframe')?.src).toBe('https://rutube.ru/play/embed/' + id + '?t=73');
    await act(async () => {
      send('ready', { videoId: id });
      send('durationChange', { duration: 100 });
      send('changeState', { state: 'playing' }, 'https://other.invalid');
      send('changeState', { state: 'playing' }, 'https://rutube.ru', window);
      send('currentTime', { time: 0 });
      send('currentTime', { time: 1 });
      send('changeState', { state: 'paused' });
    });
    expect(progress).toEqual([]);
    await act(async () => {
      send('changeState', { state: 'playing' });
      send('currentTime', { time: 3 });
      send('currentTime', { time: 4 });
      send('adStart', {});
      send('currentTime', { time: 5 });
      send('currentTime', { time: 6 });
      send('adEnd', {});
      send('currentTime', { time: 73 });
      send('currentTime', { time: 74 });
      send('currentTime', { time: 92 });
      send('currentTime', { time: 93 });
      send('changeState', { state: 'paused' });
      send('playStart', { video_id: 'another' });
      send('changeState', { state: 'playing' });
      send('currentTime', { time: 94 });
      send('currentTime', { time: 95 });
      send('playComplete', {});
    });
    expect(progress.at(-1)).toEqual({
      blockId: 'lesson-movie',
      provider: 'rutube',
      durationSeconds: 100,
      positionSeconds: 93,
      watchedSeconds: 3,
      ranges: [
        [3, 4],
        [73, 74],
        [92, 93],
      ],
    });
  });

  it('resets an embedded task video even if a copied lesson kept the same pin and URL', async () => {
    async function mount(mediaScopeKey: string) {
      await act(async () =>
        root.render(
          createElement(LessonBlocks, {
            mediaScopeKey,
            blocks: [
              {
                type: 'manual-material',
                id: 'pin',
                learningActivityVersionId: '11111111-1111-4111-8111-111111111111',
              },
            ],
            renderMaterial: () =>
              createElement(TaskBlocks, { blocks: [{ type: 'link', text: 'Робот', href: vk }] }),
          }),
        ),
      );
    }
    await mount('lesson-1');
    await act(async () => button('Открыть плеер').click());
    const frame = host.querySelector('iframe');
    expect(frame).not.toBeNull();
    await mount('lesson-1');
    expect(host.querySelector('iframe')).toBe(frame);
    await mount('lesson-2');
    expect(host.querySelector('iframe')).toBeNull();
  });

  it('keeps VK available as a link even if the iframe fails and never infers viewing from a load', async () => {
    await act(async () =>
      root.render(
        createElement(TaskBlocks, { blocks: [{ type: 'link', text: 'Робот', href: vk }] }),
      ),
    );
    await act(async () => button('Открыть плеер').click());
    const frame = host.querySelector('iframe')!;
    expect(frame.src).toBe('https://vkvideo.ru/video_ext.php?oid=-12345&id=456789');
    await act(async () => {
      frame.dispatchEvent(new Event('load'));
      frame.dispatchEvent(new Event('error'));
    });
    expect(host.querySelector('a')?.href).toBe(vk);
    expect(host.textContent).toContain('Просмотр не подтверждён');
    expect(host.textContent).toContain('Повторить загрузку');
    expect(progress).toEqual([]);
  });

  it('loads metadata on quality changes and keeps the position and play state', async () => {
    const src = '/api/learning/activities/movie.mp4';
    const fetchInfo = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ state: 'ready', qualities: [360, 480, 720], poster: false, progress: 100 }),
      );
    try {
      await act(async () =>
        root.render(
          createElement(LocalLessonVideo, {
            blockId: 'sensor',
            src,
            title: 'Датчик',
            preload: 'none',
            onError: vi.fn(),
          }),
        ),
      );
      const video = host.querySelector('video')!;
      const picker = host.querySelector('select')!;
      expect(video.preload).toBe('none');
      const play = vi.spyOn(video, 'play').mockResolvedValue();
      Object.defineProperty(video, 'duration', { value: 80 });
      for (const [quality, paused] of [
        ['360', false],
        ['', true],
        ['auto', false],
      ] as const) {
        play.mockClear();
        Object.defineProperty(video, 'paused', { value: paused, configurable: true });
        video.currentTime = 27;
        await act(async () => {
          picker.value = quality;
          picker.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(video.preload).toBe('metadata');
        video.currentTime = 0;
        await act(async () => {
          video.dispatchEvent(new Event('loadedmetadata'));
        });
        expect(video.currentTime).toBe(27);
        expect(play).toHaveBeenCalledTimes(paused ? 0 : 1);
      }
    } finally {
      fetchInfo.mockRestore();
    }
  });

  it('tracks local media after playing, skips seek and hidden-tab samples, and restores a nested position', async () => {
    const account = '11111111-1111-4111-8111-111111111111';
    const hash = 'f'.repeat(64);
    const src =
      '/api/gallery/knowledge/' +
      account +
      '/versions/' +
      account +
      '/pins/' +
      account +
      '/file/' +
      hash;
    await act(async () =>
      root.render(
        createElement(
          LessonVideoResumeContext.Provider,
          { value: { 'pin:0': { positionSeconds: 12 } } },
          createElement(LessonBlocks, {
            blocks: [{ type: 'manual-material', id: 'pin', learningActivityVersionId: account }],
            renderMaterial: () =>
              createElement(TaskBlocks, {
                blocks: [{ type: 'file', contentHash: hash, src, name: 'sensor.mp4' }],
              }),
          }),
        ),
      ),
    );
    const video = host.querySelector('video')!;
    expect(video.getAttribute('src')).toBe(src);
    vi.spyOn(video, 'play').mockResolvedValue();
    await act(async () => button('Продолжить с 00:12').click());
    expect(video.currentTime).toBe(12);
    Object.defineProperties(video, { duration: { value: 100 }, paused: { value: false } });
    function emit(name: string, position: number) {
      clock += 1_000;
      video.currentTime = position;
      video.dispatchEvent(new Event(name));
    }
    await act(async () => {
      emit('timeupdate', 5);
      emit('playing', 12);
      emit('timeupdate', 13);
      emit('seeking', 80);
      emit('playing', 80);
      emit('timeupdate', 81);
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      emit('timeupdate', 82);
      emit('timeupdate', 83);
      emit('pause', 83);
    });
    expect(progress.at(-1)).toEqual({
      blockId: 'pin:0',
      provider: 'local',
      durationSeconds: 100,
      positionSeconds: 81,
      watchedSeconds: 2,
      ranges: [
        [12, 13],
        [80, 81],
      ],
    });
  });

  it('creates a publishable external link without introducing a new lesson block type', async () => {
    const change = vi.fn();
    await act(async () =>
      root.render(
        createElement(LessonBlockEditor, { blocks: [], activities: [], onChange: change }),
      ),
    );
    await act(async () => button('+ Материал').click());
    await act(async () => button('Видео по ссылке').click());
    const [block] = change.mock.calls[0][0];
    expect(block.type).toBe('file');
    expect(lessonBlocksValid([{ ...block, url: vk }])).toBe(true);
    expect(lessonBlocksValid([{ ...block, url: 'javascript:alert(1)' }])).toBe(false);
  });

  it('prepares a pasted attachment after the selected block, with a title, and removes the empty pin on cancellation', async () => {
    const empty = { ok: true as const, status: 200, data: { items: [] } };
    vi.spyOn(api, 'authoredActivities').mockResolvedValue(empty);
    vi.spyOn(api, 'listModules').mockResolvedValue(empty);
    const upload = vi.spyOn(api, 'uploadAuthoredActivityTaskAttachment');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    function TestEditor() {
      const [blocks, setBlocks] = useState<LessonBlock[]>([
        { type: 'paragraph', id: 'first', text: 'Текст' },
        { type: 'paragraph', id: 'last', text: 'Заключение' },
      ]);
      return createElement(LessonBlockEditor, { blocks, activities: [], onChange: setBlocks });
    }
    await act(async () => root.render(createElement(TestEditor)));
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [new File(['media'], 'Светильник.mp4', { type: 'video/mp4' })] },
    });
    await act(async () => host.querySelector('textarea')!.dispatchEvent(paste));
    expect(paste.defaultPrevented).toBe(true);
    expect(
      host
        .querySelectorAll('article.lesson-block-card')[1]
        ?.querySelector('.course-material-creator'),
    ).toBeTruthy();
    expect(document.body.textContent).toContain('Светильник.mp4');
    expect(
      [...document.querySelectorAll('textarea')].some((input) => input.value === 'Светильник'),
    ).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    await act(async () => button('К уроку', document.body).click());
    expect(host.querySelectorAll('article.lesson-block-card')).toHaveLength(2);
    expect(document.body.textContent).not.toContain('Светильник.mp4');
  });

  it('checks attachment limits before opening the editor', () => {
    expect(checkTaskFile({ name: 'a.mp4', size: 50000000 } as File)).toBeNull();
    expect(checkTaskFile({ name: 'a.mp4', size: 50000001 } as File)).toContain('50 МБ');
    expect(checkTaskFile({ name: 'a.pdf', size: 25000001 } as File)).toContain('25 МБ');
    expect(checkTaskImage({ type: 'image/jpeg', size: 20000001 } as File)).toContain('20 МБ');
  });
});
