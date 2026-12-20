import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  LESSON_VIDEO_EVENT,
  LessonVideoCoverage,
  rutubeMessage,
  type LessonVideoProgress,
  type LessonVideoSource,
} from '../learning/lesson-video';
import './lesson-blocks.css';

export const LessonVideoResumeContext = createContext<
  Readonly<Record<string, { positionSeconds: number }>>
>({});
export const LessonVideoBlockContext = createContext<{
  id: string;
  scope: string | undefined;
} | null>(null);

function clock(seconds: number) {
  return (
    String(Math.floor(seconds / 60)).padStart(2, '0') +
    ':' +
    String(Math.floor(seconds % 60)).padStart(2, '0')
  );
}

function useVideoProgress(blockId: string, provider: LessonVideoProgress['provider']) {
  const saved = useContext(LessonVideoResumeContext)[blockId]?.positionSeconds ?? 0;
  const [started, setStarted] = useState(false);
  const [watched, setWatched] = useState(0);
  const anchor = useRef<HTMLElement | null>(null);
  const tracker = useMemo(() => {
    const coverage = new LessonVideoCoverage();
    let changed = false;
    let lastEmission = 0;
    function flush() {
      if (!changed || !anchor.current) return;
      changed = false;
      const detail: LessonVideoProgress = { blockId, provider, ...coverage.snapshot() };
      if (!detail.ranges.length) return;
      anchor.current.dispatchEvent(new CustomEvent(LESSON_VIDEO_EVENT, { bubbles: true, detail }));
      setWatched(Math.floor(detail.watchedSeconds));
    }
    function interrupt() {
      coverage.interrupt();
      flush();
    }
    function sample(position: number, duration: number, rate = 1) {
      if (document.visibilityState !== 'visible') {
        interrupt();
        return;
      }
      const now = performance.now();
      if (!coverage.sample(position, duration, now, rate)) return;
      changed = true;
      if (now - lastEmission >= 5_000) {
        lastEmission = now;
        flush();
      }
    }
    return { sample, interrupt };
  }, [blockId, provider]);
  useEffect(() => {
    document.addEventListener('visibilitychange', tracker.interrupt);
    window.addEventListener('pagehide', tracker.interrupt);
    return () => {
      document.removeEventListener('visibilitychange', tracker.interrupt);
      window.removeEventListener('pagehide', tracker.interrupt);
    };
  }, [tracker]);
  const bind = useMemo(
    () => (element: HTMLElement | null) => {
      if (!element) tracker.interrupt();
      anchor.current = element;
    },
    [tracker],
  );
  return {
    tracker,
    bind,
    watched,
    resume: !started && Number.isFinite(saved) && saved >= 1 ? saved : 0,
    start: () => setStarted(true),
  };
}

interface LocalVideoProps {
  readonly blockId: string;
  readonly src: string;
  readonly title: string;
  readonly preload: 'metadata' | 'none';
  readonly onError: () => void;
  readonly onLoadedData?: () => void;
}

export function LocalLessonVideo({
  blockId,
  src,
  title,
  preload,
  onError,
  onLoadedData,
}: LocalVideoProps) {
  const { bind, tracker, resume, start } = useVideoProgress(blockId, 'local');
  const video = useRef<HTMLVideoElement | null>(null);
  const playing = useRef(false);
  const [duration, setDuration] = useState(Number.POSITIVE_INFINITY);
  function timeUpdate(player: HTMLVideoElement) {
    if (playing.current && !player.seeking && !player.paused) {
      tracker.sample(player.currentTime, player.duration, player.playbackRate);
    }
  }
  function stop(player: HTMLVideoElement) {
    if (playing.current && !player.seeking)
      tracker.sample(player.currentTime, player.duration, player.playbackRate);
    pause();
  }
  function pause() {
    playing.current = false;
    tracker.interrupt();
  }
  return (
    <>
      <video
        ref={(element) => {
          video.current = element;
        }}
        controls
        playsInline
        preload={resume > 0 ? 'metadata' : preload}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        src={src}
        aria-label={title}
        onError={() => {
          pause();
          onError();
        }}
        onLoadedData={onLoadedData}
        onPlaying={(event) => {
          start();
          playing.current = true;
          timeUpdate(event.currentTarget);
        }}
        onTimeUpdate={(event) => timeUpdate(event.currentTarget)}
        onSeeking={pause}
        onWaiting={pause}
        onPause={(event) => stop(event.currentTarget)}
        onEnded={(event) => stop(event.currentTarget)}
        onRateChange={tracker.interrupt}
      />
      <span ref={bind} hidden />
      {resume > 0 && resume < Math.floor(duration) ? (
        <button
          className="lesson-video-resume"
          type="button"
          onClick={() => {
            if (!video.current) return;
            tracker.interrupt();
            video.current.currentTime = resume;
            video.current.focus();
            void video.current.play().catch(() => video.current?.focus());
          }}
        >
          Продолжить с {clock(resume)}
        </button>
      ) : null}
    </>
  );
}

interface ExternalVideoProps {
  readonly blockId: string;
  readonly title: string;
  readonly href: string;
  readonly source: LessonVideoSource;
}

export function ExternalLessonVideo({ blockId, title, href, source }: ExternalVideoProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [player, setPlayer] = useState<{ src: string } | null>(null);
  const [error, setError] = useState(false);
  const { bind, tracker, resume, start, watched } = useVideoProgress(blockId, source.provider);
  const name = source.provider === 'vk' ? 'VK Видео' : 'RUTUBE';

  useEffect(() => {
    const element = frame.current;
    if (!element || !player || error) return;
    const fail = () => {
      tracker.interrupt();
      setError(true);
    };
    element.addEventListener('error', fail);
    return () => element.removeEventListener('error', fail);
  }, [player, error, tracker]);

  useEffect(() => {
    if (!player || error || source.provider !== 'rutube') return;
    // RUTUBE embed protocol https://rutube.ru/info/embed/
    let playing = false;
    let advertising = false;
    let duration = 0;
    let sameVideo = true;
    function message(event: MessageEvent) {
      if (
        !frame.current ||
        event.origin !== 'https://rutube.ru' ||
        event.source !== frame.current.contentWindow
      )
        return;
      const info = rutubeMessage(event.data);
      if (!info) return;
      const { type, data } = info;
      if (type === 'player:init' || type === 'player:ready' || type === 'player:playStart') {
        const id = data.videoId ?? data.video_id;
        if (typeof id === 'string' && id.toLowerCase() !== source.id) {
          sameVideo = false;
          tracker.interrupt();
        }
      }
      if (!sameVideo) return;
      if (type === 'player:changeState') {
        playing = data.state === 'playing';
        if (!playing) tracker.interrupt();
      }
      if (type === 'player:rollState' || type === 'player:adStart' || type === 'player:adEnd') {
        advertising =
          type === 'player:adStart' || (type === 'player:rollState' && data.state !== 'complete');
        tracker.interrupt();
      }
      if (type === 'player:durationChange' && !advertising && typeof data.duration === 'number')
        duration = data.duration;
      if (
        type === 'player:currentTime' &&
        playing &&
        !advertising &&
        typeof data.time === 'number'
      ) {
        tracker.sample(data.time, duration);
      }
      if (type === 'player:error' || type === 'player:playComplete') {
        playing = false;
        tracker.interrupt();
        if (type === 'player:error') setError(true);
      }
    }
    window.addEventListener('message', message);
    return () => {
      window.removeEventListener('message', message);
      tracker.interrupt();
    };
  }, [player, error, source.provider, source.id, tracker]);

  function show(from = 0) {
    const url = new URL(source.embed);
    if (from && source.provider === 'rutube') url.searchParams.set('t', String(Math.floor(from)));
    start();
    setError(false);
    setPlayer({ src: url.href });
  }

  return (
    <figure className="lesson-external-video" ref={bind}>
      <figcaption>
        <strong>{title || name}</strong>
        <a href={href} target="_blank" rel="noopener noreferrer">
          Открыть в {name} <span aria-hidden="true">↗︎</span>
        </a>
      </figcaption>
      {player && !error ? (
        <iframe
          ref={frame}
          title={name + ' · ' + title}
          src={player.src}
          allowFullScreen
          allow="fullscreen; encrypted-media; picture-in-picture"
          sandbox="allow-scripts allow-same-origin allow-presentation"
          referrerPolicy="no-referrer"
        />
      ) : (
        <div className="lesson-video-start">
          {error ? (
            <span role="status">Плеер недоступен. Попробуйте открыть видео отдельно.</span>
          ) : null}
          <button type="button" onClick={() => show()}>
            <span aria-hidden="true">▶︎</span>{' '}
            {error ? 'Повторить загрузку' : 'Открыть плеер ' + name}
          </button>
          {resume > 0 && source.provider === 'rutube' ? (
            <button type="button" onClick={() => show(resume)}>
              Продолжить с {clock(resume)}
            </button>
          ) : null}
        </div>
      )}
      {player && !error ? (
        <button className="lesson-video-resume" type="button" onClick={() => setPlayer(null)}>
          Закрыть плеер
        </button>
      ) : null}
      <small>
        {watched > 0
          ? 'Просмотрено за этот сеанс · ' + clock(watched)
          : source.provider === 'vk'
            ? 'Просмотр не подтверждён. Для проверки выполните задание к видео, если оно есть.'
            : 'Просмотр не подтверждён. Учитывается только воспроизведение в плеере урока.'}
      </small>
    </figure>
  );
}
