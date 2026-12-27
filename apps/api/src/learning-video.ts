import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const allowed = ['-protocol_whitelist', 'file', '-f', 'mov'];
const limits = { windowsHide: true, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' as const };

// One private workspace. Input names and encoder arguments never come from the upload.
export async function encodeLessonVideo(
  input: Buffer,
  save: (variant: string, bytes: Buffer) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'asa-video-'));
  try {
    const source = join(dir, 'input.mp4');
    await writeFile(source, input, { mode: 0o600 });
    const { stdout } = await run(
      'ffprobe',
      [
        '-v',
        'error',
        ...allowed,
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height:format=duration',
        '-of',
        'json',
        source,
      ],
      { ...limits, timeout: 15000 },
    );
    const probe = JSON.parse(stdout);
    const { width, height, codec_name } = probe.streams[0];
    const seconds = Number(probe.format.duration);
    if (
      codec_name !== 'h264' ||
      !(seconds > 0 && seconds <= 7200) ||
      !(width >= 2 && height >= 2 && width * height <= 16777216)
    )
      throw new Error('Unsupported recording');
    const encode = async (args: string[], name: string, timeout: number) => {
      const file = join(dir, name);
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-threads',
          '2',
          ...allowed,
          '-i',
          source,
          '-map',
          '0:v:0',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-sn',
          '-dn',
          ...args,
          '-threads',
          '2',
          file,
        ],
        { ...limits, timeout },
      );
      return file;
    };
    const poster = await encode(
      ['-vf', "scale='min(800,iw)':-2", '-frames:v', '1', '-q:v', '4'],
      'poster.jpg',
      30000,
    );
    await save('poster', await readFile(poster));
    const edge = Math.min(width, height);
    const sizes = [360, 480, 720].filter((h) => h <= edge);
    if (!sizes.length) sizes.push(edge - (edge % 2));
    const qualities: number[] = [];
    for (const h of sizes) {
      const cap = h <= 360 ? '650k' : h <= 480 ? '1100k' : '2200k';
      const file = await encode(
        [
          '-map',
          '0:a:0?',
          '-vf',
          'scale=if(gt(iw\\,ih)\\,-2\\,' +
            h +
            '):if(gt(iw\\,ih)\\,' +
            h +
            '\\,-2):flags=lanczos,setsar=1',
          '-fpsmax',
          '30',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '25',
          '-maxrate',
          cap,
          '-bufsize',
          '4400k',
          '-pix_fmt',
          'yuv420p',
          '-g',
          '60',
          '-c:a',
          'aac',
          '-b:a',
          '96k',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          '-fs',
          String(input.length + 65536),
        ],
        h + '.mp4',
        600000,
      );
      const size = (await stat(file)).size;
      // Keep an already smaller original. Never serve an output cut short by -fs.
      if (size > 0 && size < input.length) {
        const check = await run(
          'ffprobe',
          ['-v', 'error', ...allowed, '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
          { ...limits, timeout: 15000 },
        );
        if (Math.abs(Number(check.stdout) - seconds) < 0.5) {
          await save(String(h), await readFile(file));
          qualities.push(h);
        }
      }
      await rm(file);
    }
    return qualities;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
