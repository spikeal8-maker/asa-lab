/** Validate bounded, passive author media before entering the private version store.
 * No decoding, external lookup, process launch or learner upload extension. */
function wave(data: Buffer): boolean {
  if (
    data.length < 46 ||
    !data.subarray(0, 4).equals(Buffer.from('RIFF')) ||
    data.readUInt32LE(4) !== data.length - 8 ||
    data.toString('latin1', 8, 12) !== 'WAVE'
  )
    return false;
  let stride = 0,
    size = 0,
    offset = 12;
  let chunks = 0;
  while (offset + 8 <= data.length && ++chunks <= 4096) {
    const tag = data.toString('latin1', offset, offset + 4);
    const length = data.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > data.length) return false;
    if (tag === 'fmt ') {
      if (stride || length < 16 || data.readUInt16LE(offset) !== 1) return false;
      const channels = data.readUInt16LE(offset + 2);
      const frequency = data.readUInt32LE(offset + 4);
      const bits = data.readUInt16LE(offset + 14);
      stride = data.readUInt16LE(offset + 12);
      if (
        ![1, 2].includes(channels) ||
        ![8, 16, 24, 32].includes(bits) ||
        frequency < 8000 ||
        frequency > 192000 ||
        stride !== (channels * bits) / 8 ||
        data.readUInt32LE(offset + 8) !== frequency * stride
      )
        return false;
    }
    if (tag === 'data') {
      if (!stride || size || !length || length % stride) return false;
      size = length;
    }
    offset += length + (length % 2);
  }
  return offset === data.length && size > 0;
}

function layerThree(data: Buffer): boolean {
  let pos = 0;
  if (data.toString('latin1', 0, 3) === 'ID3') {
    if (data.length < 10 || ![2, 3, 4].includes(data[3]!)) return false;
    const size = data.subarray(6, 10);
    if (size.some((byte) => byte >= 128)) return false;
    pos = 10 + size.reduce((n, byte) => 128 * n + byte, 0);
    if (data[3] === 4 && data[5]! & 16) pos += 10;
    if (pos > 4_000_000) return false;
  }
  const end =
    data.length >= 128 && data.toString('latin1', data.length - 128, data.length - 125) === 'TAG'
      ? data.length - 128
      : data.length;
  const rates = [44100, 48000, 32000];
  const high = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const low = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  let frames = 0;
  while (pos + 4 <= end) {
    const header = data.readUInt32BE(pos);
    const version = (header >>> 19) & 3;
    if (header >>> 21 !== 2047 || version === 1 || ((header >>> 17) & 3) !== 1) return false;
    const frequency = rates[(header >>> 10) & 3];
    const bitrate = (version === 3 ? high : low)[(header >>> 12) & 15];
    if (!frequency || !bitrate) return false;
    const rate = frequency / (version === 3 ? 1 : version === 2 ? 2 : 4);
    pos += Math.floor(((version === 3 ? 144000 : 72000) * bitrate) / rate) + ((header >>> 9) & 1);
    frames++;
  }
  return frames >= 2 && pos === end;
}

interface MediaBox {
  tag: string;
  start: number;
  end: number;
}
function video(data: Buffer): boolean {
  let remaining = 8192;
  function boxes(start: number, end: number): MediaBox[] {
    const entries: MediaBox[] = [];
    for (let offset = start; offset < end;) {
      if (offset + 8 > end || --remaining < 0) throw new Error('invalid media box');
      const tag = data.toString('latin1', offset + 4, offset + 8);
      let length = data.readUInt32BE(offset);
      const header = length === 1 ? 16 : 8;
      if (offset + header > end) throw new Error('missing media size');
      if (length === 1) length = Number(data.readBigUInt64BE(offset + 8));
      else if (length === 0) length = end - offset;
      if (length < header || length > end - offset) throw new Error('invalid media size');
      entries.push({ tag, start: offset + header, end: offset + length });
      offset += length;
    }
    return entries;
  }
  const top = boxes(0, data.length);
  const type = top[0];
  if (
    type?.tag !== 'ftyp' ||
    type.end - type.start < 8 ||
    !['mp41', 'mp42', 'isom', 'iso2', 'iso5', 'iso6', 'avc1', 'M4V '].includes(
      data.toString('latin1', type.start, type.start + 4),
    ) ||
    !top.some((box) => box.tag === 'mdat' && box.end - box.start >= 8)
  )
    return false;
  const children = (box: MediaBox, tag: string) =>
    boxes(box.start, box.end).filter((child) => child.tag === tag);
  const movies = top.filter((box) => box.tag === 'moov');
  if (movies.length !== 1) return false;
  let videoTrack = false;
  for (const track of children(movies[0]!, 'trak')) {
    for (const media of children(track, 'mdia')) {
      const handler = children(media, 'hdlr')[0];
      if (!handler || handler.end - handler.start < 12) return false;
      const kind = data.toString('latin1', handler.start + 8, handler.start + 12);
      if (kind !== 'vide' && kind !== 'soun') return false;
      const info = children(media, 'minf')[0];
      if (!info) return false;
      const references = children(info, 'dinf')[0];
      const table = children(info, 'stbl')[0];
      if (!references || !table) return false;
      const dref = children(references, 'dref')[0];
      const stsd = children(table, 'stsd')[0];
      if (!dref || !stsd || dref.end - dref.start < 8 || stsd.end - stsd.start < 8) return false;
      const refs = boxes(dref.start + 8, dref.end);
      if (
        !refs.length ||
        refs.length !== data.readUInt32BE(dref.start + 4) ||
        refs.some(
          (ref) =>
            ref.tag !== 'url ' || ref.end - ref.start !== 4 || data.readUInt32BE(ref.start) !== 1,
        )
      )
        return false;
      const samples = boxes(stsd.start + 8, stsd.end);
      if (!samples.length || samples.length !== data.readUInt32BE(stsd.start + 4)) return false;
      for (const sample of samples) {
        if (kind === 'vide') {
          if (
            !['avc1', 'avc3'].includes(sample.tag) ||
            sample.end - sample.start < 78 ||
            !boxes(sample.start + 78, sample.end).some(
              (child) => child.tag === 'avcC' && child.end - child.start >= 7,
            )
          )
            return false;
          videoTrack = true;
        } else if (sample.tag !== 'mp4a' || sample.end - sample.start < 28) return false;
      }
    }
  }
  return videoTrack;
}
export function validLessonMedia(data: Buffer, extension: 'mp3' | 'mp4' | 'wav') {
  try {
    return extension === 'mp3' ? layerThree(data) : extension === 'wav' ? wave(data) : video(data);
  } catch {
    return false;
  }
}
