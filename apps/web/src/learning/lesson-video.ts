export interface LessonVideoSource {
  provider: 'rutube' | 'vk';
  id: string;
  embed: string;
}

export interface LessonVideoProgress {
  blockId: string;
  provider: 'local' | LessonVideoSource['provider'];
  durationSeconds: number;
  positionSeconds: number;
  watchedSeconds: number;
  ranges: Array<[number, number]>;
}

export const LESSON_VIDEO_EVENT = 'asa:lesson-video';

/** Build a new embed URL. No author-provided iframe, arbitrary origin or query parameters. */
export function lessonVideoSource(value: string): LessonVideoSource | null {
  if (!/^https:\/\//i.test(value) || /[\s\\]/u.test(value) || value.length > 2_000) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^www\./u, '');
  if (host === 'rutube.ru') {
    const id = /^\/(?:video|shorts|play\/embed)\/([a-f0-9]{32})\/?$/i
      .exec(url.pathname)?.[1]
      ?.toLowerCase();
    if (!id) return null;
    const embed = new URL('https://rutube.ru/play/embed/' + id);
    const token = url.searchParams.get('p');
    if (token !== null) {
      if (!/^[a-z0-9_-]{8,128}$/i.test(token) || url.searchParams.getAll('p').length > 1)
        return null;
      embed.searchParams.set('p', token);
    }
    return { provider: 'rutube', id, embed: embed.href };
  }
  if (!['vkvideo.ru', 'vk.com', 'vk.ru', 'm.vk.com', 'm.vk.ru'].includes(host)) return null;
  const direct = /^\/video(-?[1-9]\d{0,11})_([1-9]\d{0,11})\/?$/.exec(url.pathname);
  const embedded = url.pathname === '/video_ext.php';
  if (!direct && !embedded) return null;
  const owner = direct?.[1] ?? url.searchParams.get('oid');
  const video = direct?.[2] ?? url.searchParams.get('id');
  if (!owner || !video || !/^-?[1-9]\d{0,11}$/.test(owner) || !/^[1-9]\d{0,11}$/.test(video))
    return null;
  if (embedded && ['id', 'oid', 'hash'].some((key) => url.searchParams.getAll(key).length > 1))
    return null;
  const embed = new URL('https://vkvideo.ru/video_ext.php');
  embed.searchParams.set('oid', owner);
  embed.searchParams.set('id', video);
  const hash = url.searchParams.get('hash');
  if (embedded && hash !== null) {
    if (!/^[a-f0-9]{8,64}$/i.test(hash)) return null;
    embed.searchParams.set('hash', hash);
  }
  return { provider: 'vk', id: owner + '_' + video, embed: embed.href };
}

/** Only contiguous playback counts. Keep holes when seeking and never fill gaps on overflow. */
export class LessonVideoCoverage {
  private ranges: Array<[number, number]> = [];
  private previous: { time: number; seconds: number } | null = null;
  private duration = 0;
  private position = 0;

  interrupt() {
    this.previous = null;
  }

  sample(seconds: number, duration: number, time: number, rate = 1): boolean {
    if (
      !Number.isFinite(seconds) ||
      !Number.isFinite(duration) ||
      duration < 1 ||
      duration > 86_400 ||
      seconds < 0 ||
      seconds > duration ||
      !Number.isFinite(rate) ||
      rate <= 0
    ) {
      this.interrupt();
      return false;
    }
    if (this.duration && Math.abs(this.duration - duration) > 1) {
      this.ranges = [];
      this.interrupt();
    }
    this.duration = duration;
    const previous = this.previous;
    this.previous = { seconds, time };
    if (!previous) return false;
    const elapsed = (time - previous.time) / 1_000;
    const advance = seconds - previous.seconds;
    if (advance <= 0 || elapsed <= 0 || elapsed > 3 || advance > elapsed * Math.min(rate, 2) + 0.25)
      return false;
    this.position = seconds;
    const intervals: Array<[number, number]> = [...this.ranges, [previous.seconds, seconds]];
    intervals.sort((left, right) => left[0] - right[0]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of intervals) {
      const last = merged.at(-1);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    this.ranges = merged.slice(0, 128);
    return true;
  }

  snapshot(): Pick<
    LessonVideoProgress,
    'durationSeconds' | 'positionSeconds' | 'watchedSeconds' | 'ranges'
  > {
    // Persist whole seconds only. Rounding each incoming sample would lose
    // subsecond playback or credit gaps around a seek as full seconds.
    const durationSeconds = Math.floor(this.duration);
    const ranges: Array<[number, number]> = [];
    for (const [start, end] of this.ranges) {
      const first = Math.ceil(start);
      const last = Math.min(durationSeconds, Math.floor(end));
      if (last > first) ranges.push([first, last]);
    }
    return {
      durationSeconds,
      positionSeconds: Math.min(durationSeconds, Math.floor(this.position)),
      watchedSeconds: ranges.reduce((total, [start, end]) => total + end - start, 0),
      ranges,
    };
  }
}

export function rutubeMessage(
  value: unknown,
): { type: string; data: Record<string, unknown> } | null {
  if (typeof value === 'string' && value.length < 32_768) {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('type' in value) ||
    typeof value.type !== 'string' ||
    !('data' in value) ||
    !value.data ||
    typeof value.data !== 'object'
  )
    return null;
  return { type: value.type, data: value.data as Record<string, unknown> };
}
