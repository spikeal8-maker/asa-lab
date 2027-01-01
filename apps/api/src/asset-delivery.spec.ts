import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type pg from 'pg';
import { cacheControlFor, contentSecurityPolicyFor, createApiApp } from './app.factory.js';

const HASHED_SCRIPT = 'assets/index-DuJpyya8.js';
const OWNER_ASSET = 'assets/arduino-uno.svg';

describe('production web policy', () => {
  const root = join(__dirname, '../../..');
  const caddy = readFileSync(join(root, 'docker/web/Caddyfile'), 'utf8');

  it('recognizes the same Vite paths as the standalone API', () => {
    const matcher = /@hashed path_regexp hashed (\S+)/.exec(caddy)?.[1];
    if (!matcher) throw new Error('Missing Caddy immutable matcher');
    const immutable = new RegExp(matcher);
    const copied = readdirSync(join(root, 'apps/web/public/assets')).map(
      (name) => 'assets/' + name,
    );
    for (const path of [
      'guest-lab/alikin-business.webp',
      'guest-lab/tt-data.gz',
      'guest-lab/labs/electronics.js',
      'assets/assignments/example-AbcD1234.webp',
      'vite-preload-recovery.js',
      'projects/a/project-ABCDEFGH.html',
      'assets/noto-sans-symbols-2-v25-symbols.woff2',
      ...copied,
    ]) {
      expect(immutable.test('/' + path), path).toBe(false);
      expect(cacheControlFor(path), path).toBe('no-cache');
    }
    for (const path of [HASHED_SCRIPT, 'assets/main-a0_3-Az9.css', 'assets/text-BBoRd2kD.woff2']) {
      expect(immutable.test('/' + path), path).toBe(true);
      expect(cacheControlFor(path), path).toContain('immutable');
    }
  });

  it('limits frames to local PDFs and approved video players with plugins disabled', () => {
    const portal = /header @shell \{\s+Content-Security-Policy "([^"]+)"/.exec(caddy)?.[1];
    const api = contentSecurityPolicyFor('https', 'asa.invalid');
    expect(portal).toContain("object-src 'none'");
    expect(api).toContain("object-src 'none'");
    const report = /Content-Security-Policy-Report-Only "([^"]+)"/.exec(caddy)?.[1];
    for (const policy of [api, report]) {
      expect(policy?.split('; ').filter((item) => item.startsWith('frame-src '))).toEqual([
        "frame-src 'self' blob: https://rutube.ru/play/embed/ https://vkvideo.ru/video_ext.php https://www.youtube-nocookie.com/embed/",
      ]);
    }
    expect(api).toContain("media-src 'self' blob:;");
  });

  it('keeps origin-specific policies separate and leaves hardware access intact', () => {
    expect(caddy).toContain('header ?Strict-Transport-Security "max-age=86400"');
    expect(caddy).toContain('header ?Permissions-Policy "geolocation=(), payment=()"');
    expect(caddy).toContain('@shell not path /internal/blocks/* /api/* /health/* /guest-lab/*');
    expect(caddy).toContain('header X-Frame-Options SAMEORIGIN');
    expect(caddy).toContain('header Content-Security-Policy "frame-ancestors \'self\'"');
    const guest = /header @guest Content-Security-Policy "([^"]+)"/.exec(caddy)?.[1];
    expect(guest).toContain("script-src 'self';");
    expect(guest).toContain("frame-ancestors 'none'");
    expect(guest).toContain("img-src 'self' data: blob:");
    expect(guest).toContain("worker-src 'self' blob:");
    expect(guest).toContain("frame-src 'self' blob:;");
    expect(caddy).toMatch(/Content-Security-Policy-Report-Only "[^"]+report-to asa-csp"/);
    expect(caddy).toContain('asa-csp="/csp-report"');
    expect(caddy).toMatch(/@cspReport \{\s+path \/csp-report\s+method POST/);
    expect(caddy).toMatch(/handle @cspReport \{\s+respond 204\s+\}/);
  });
});

describe('cache policy', () => {
  it('lets a browser hold a content-hashed file', () => {
    expect(cacheControlFor(HASHED_SCRIPT)).toBe('public, max-age=31536000, immutable');
    expect(cacheControlFor('assets/CheckersModuleExperience-vBn2tsLy.js')).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(cacheControlFor('assets/index-BBoRd2kD.css')).toBe(
      'public, max-age=31536000, immutable',
    );
  });

  it('never holds the entry document', () => {
    expect(cacheControlFor('index.html')).toBe('no-cache');
  });

  it('never holds owner-supplied assets that carry no hash', () => {
    // These sit in the same /assets/ directory as the build output, which is
    // why the rule matches the filename shape and not the directory. Getting
    // this wrong is not recoverable: the file stays in browsers for a year.
    expect(cacheControlFor(OWNER_ASSET)).toBe('no-cache');
    expect(cacheControlFor('manifest.json')).toBe('no-cache');
    expect(cacheControlFor('breadboard-small.svg')).toBe('no-cache');
    expect(cacheControlFor('pin-map.json')).toBe('no-cache');
    expect(cacheControlFor('noto-sans-symbols-2-v25-symbols.woff2')).toBe('no-cache');
  });

  it('does not mistake a short suffix for a content hash', () => {
    expect(cacheControlFor('logo-2x.png')).toBe('no-cache');
    expect(cacheControlFor('board-v2.svg')).toBe('no-cache');
  });
});

describe('asset delivery over HTTP', () => {
  let webDist: string;
  const apps: Array<Awaited<ReturnType<typeof createApiApp>>> = [];

  beforeAll(() => {
    webDist = mkdtempSync(join(tmpdir(), 'asa-web-dist-'));
    mkdirSync(join(webDist, 'assets'));
    mkdirSync(join(webDist, 'guest-lab'));
    writeFileSync(join(webDist, 'guest-lab', 'alikin-business.webp'), 'portrait');
    writeFileSync(join(webDist, 'index.html'), '<!doctype html><title>ASA Lab</title>');
    // Above the compression threshold so the encoding is exercised.
    writeFileSync(join(webDist, HASHED_SCRIPT), `console.log("${'x'.repeat(4000)}");`);
    writeFileSync(join(webDist, OWNER_ASSET), `<svg>${'y'.repeat(4000)}</svg>`);
  });

  afterAll(() => {
    rmSync(webDist, { recursive: true, force: true });
  });

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()?.close();
    }
  });

  async function server() {
    const pool = {
      query: vi.fn(async () => ({ rows: [] })),
      end: vi.fn(async () => undefined),
    } as unknown as pg.Pool;
    const app = await createApiApp({ pool, webDist, logRequests: false });
    apps.push(app);
    return app.getHttpAdapter().getInstance();
  }

  it('marks the hashed bundle immutable and the SPA document revalidated', async () => {
    const fastify = await server();

    const script = await fastify.inject({ method: 'GET', url: `/${HASHED_SCRIPT}` });
    expect(script.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    const portrait = await fastify.inject({
      method: 'GET',
      url: '/guest-lab/alikin-business.webp',
    });
    expect(portrait.statusCode).toBe(200);
    expect(portrait.headers['cache-control']).toBe('no-cache');

    const document = await fastify.inject({
      method: 'GET',
      url: '/projects/project-1/electronics/edit',
    });
    expect(document.statusCode).toBe(200);
    expect(document.headers['cache-control']).toBe('no-cache');

    const unknown = await fastify.inject({ method: 'GET', url: '/some/spa/route' });
    expect(unknown.statusCode).toBe(404);

    const ownerAsset = await fastify.inject({ method: 'GET', url: `/${OWNER_ASSET}` });
    expect(ownerAsset.headers['cache-control']).toBe('no-cache');
  });

  it('compresses what it sends when the client accepts it', async () => {
    const fastify = await server();

    const compressed = await fastify.inject({
      method: 'GET',
      url: `/${HASHED_SCRIPT}`,
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(compressed.headers['content-encoding']).toBe('gzip');

    const plain = await fastify.inject({
      method: 'GET',
      url: `/${HASHED_SCRIPT}`,
      headers: { 'accept-encoding': 'identity' },
    });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.rawPayload.length).toBeGreaterThan(compressed.rawPayload.length);
  });
});
