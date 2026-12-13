import { expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { htmlProject, offlineDownload, threeScript } from './ai-html-project';
import { codePreviewDocument } from './ai-code-preview';

it('binds only basename JS and CSS references without fetching other paths', () => {
  const source =
    '<link rel="stylesheet" href="./board.css"><canvas id="board"></canvas><script src="game.js"></script><script src="../other.js"></script>';
  const scan = htmlProject(source);
  expect(scan.names).toEqual(['board.css', 'game.js']);
  const result = htmlProject(
    source,
    new Map([
      ['game.js', 'window.test="</script><script>";'],
      ['board.css', 'canvas{width:80px}'],
      ['other.js', 'outside=true'],
    ]),
  );
  expect(result.html).toContain('<style>canvas{width:80px}</style>');
  expect(result.html).toContain('<\\/script>');
  expect(result.html).not.toContain('outside=true');
  expect(result.problems).toHaveLength(1);
  expect(codePreviewDocument(result.html, true)).not.toContain('../other.js');
  expect(htmlProject('<script src="missing.js"></script>').problems[0]).toContain('missing.js');
});
it('uses the pinned Three.js library for a global and standard imports in the sandbox and exported file', async () => {
  const source =
    '<!doctype html><script src="https://cdn.invalid/three.min.js"></script><script type="module">import * as THREE from "three";import { Scene as World } from "three";window.result=new World() instanceof THREE.Scene;</script>';
  const project = htmlProject(source);
  expect(project.needsThree).toBe(true);
  expect(htmlProject('<script>new THREE.Scene()</script>').needsThree).toBe(true);
  expect(project.html).not.toContain('cdn.invalid');
  const lib = await threeScript();
  expect(lib).toContain('The MIT License');
  expect(lib.match(/<\/script>/gi)).toHaveLength(1);
  const doc = offlineDownload(project.html, lib);
  expect(doc.startsWith('<!DOCTYPE html>')).toBe(true);
  const scripts = [...doc.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1])
    .join('\n');
  // Execute only the installed first-party test fixture and packaged library.
  const window: { result?: boolean; THREE?: { REVISION: string } } = {};
  runInNewContext(scripts, { window }, { timeout: 3000 });
  expect(window.THREE?.REVISION).toBe('185');
  expect(window.result).toBe(true);
  const preview = codePreviewDocument(project.html, true, false, new Map(), lib);
  expect(preview).toContain('window.THREE');
  expect(preview).toContain("connect-src 'none'");
  expect(preview).not.toContain('cdn.invalid');
  expect(codePreviewDocument('<svg/>', true, true, new Map(), lib)).not.toContain('window.THREE');
});
it('bounds expansion before repeating a referenced script', () => {
  const result = htmlProject(
    '<script src="a.js"></script>'.repeat(4),
    new Map([['a.js', 'a'.repeat(80000)]]),
  );
  expect(result.problems[0]).toContain('Слишком большой');
  expect(result.html.length).toBeLessThan(200);
});

it('defers only external classic scripts that opt into ordered execution', () => {
  const snippets = ['defer', 'defer async', '', 'type="module" defer'].map(
    (attrs) => `<script ${attrs} src="main.js"></script>`,
  );
  const result = htmlProject(
    snippets.join('') + '<script defer>window.inline=true</script>',
    new Map([['main.js', 'window.test="</script>";']]),
  );
  expect(result.problems).toEqual([]);
  expect(result.html.match(/<script type="module">/g)).toHaveLength(2);
  expect(result.html.match(/document.createElement\('script'\)/g)).toHaveLength(1);
  expect(result.html.match(/<\/script>/gi)).toHaveLength(5);
  expect(result.html).toContain('<script defer="">window.inline=true</script>');
  expect(codePreviewDocument(result.html, false)).not.toContain('document.createElement');
});

it('preserves slider ranges in the sandbox for simulation controls', () => {
  const preview = codePreviewDocument(
    '<input id="rpm" type="range" min="0" max="300" step="5">',
    true,
  );
  expect(preview).toContain('max=&quot;300&quot;');
  expect(preview).toContain('step=&quot;5&quot;');
});
