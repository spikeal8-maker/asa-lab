import console from 'node:console';
import { readFile, readdir, stat } from 'node:fs/promises';
import process from 'node:process';
import { resolve } from 'node:path';

const assetsDirectory = resolve('apps/web/dist/assets');
const files = await readdir(assetsDirectory, { withFileTypes: true });
const javascript = await Promise.all(
  files
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map(async (entry) => {
      const { size } = await stat(resolve(assetsDirectory, entry.name));
      return { name: entry.name, size };
    }),
);

const budgets = [
  { label: 'initial application', prefix: 'index-', maximum: 570_000 },
  // MATH-1 recorded 208672 bytes (+1.80% from 204980) after DeviceModel
  // and DC power-balance work, with a 209000-byte ceiling.
  // Classroom D13 adds joint clock/native-image commit and lifecycle handling.
  // CI 86f112b5 measured 216616 bytes; the original ceiling failed.
  // Local owned checkout on bacd4cf8 + 9 reviewed paths measured 217259 bytes,
  // +592 bytes from the 216667-byte bacd build. This is a local build measurement.
  // Owner approved 222000 on 2026-10-24 for the native optical sink.
  // Exact 67270cec CI measured 221556 bytes; startup and other editor caps stay intact.
  { label: 'electronics editor', prefix: 'SchematicEditor-', maximum: 222_000 },
  { label: 'chess editor', prefix: 'ChessModuleExperience-', maximum: 255_000 },
  { label: 'checkers editor', prefix: 'CheckersModuleExperience-', maximum: 160_000 },
  { label: '3D editor', prefix: 'ThreeDEditor-', maximum: 2_900_000 },
  { label: 'Three.js vendor', prefix: 'three-vendor-', maximum: 620_000 },
  { label: 'Arduino editor', prefix: 'ArduinoCodePanel-', maximum: 2_000_000 },
];

let failed = false;
for (const budget of budgets) {
  const matches = javascript
    .filter((entry) => entry.name.startsWith(budget.prefix))
    .sort((left, right) => right.size - left.size);
  const asset = matches[0];
  if (!asset) {
    console.error(`BUNDLE BUDGET FAIL: ${budget.label} asset is missing`);
    failed = true;
    continue;
  }
  const status = asset.size <= budget.maximum ? 'PASS' : 'FAIL';
  console.log(`${status} ${budget.label}: ${asset.size}/${budget.maximum} bytes (${asset.name})`);
  if (status === 'FAIL') failed = true;
}

// The complete eager graph matters, not just index-*. Moving bytes into an
// eagerly imported chunk must not bypass the Home startup budget. Dynamic
// destination/editor imports are deliberately excluded until navigated to.
const manifest = JSON.parse(await readFile(resolve('apps/web/dist/.vite/manifest.json'), 'utf8'));
const portal = 'index.html';
const cad = 'src/modules/cad-editor-activity.ts';
const entries = Object.keys(manifest).filter((key) => manifest[key].isEntry);
if (entries.length !== 2 || !entries.includes(portal) || !entries.includes(cad)) {
  throw new Error('Expected exactly the portal and hosted CAD activity entrypoints');
}

// Both HTML documents load independently. Count shared dependencies in each
// graph, and never permit the hosted CAD observer to run on the portal.
async function checkGraph(root, label, maximum) {
  const graph = new Set();
  const visited = new Set();
  function visit(key) {
    if (visited.has(key)) return;
    if (key !== root && entries.includes(key)) throw new Error(`Unexpected eager import: ${key}`);
    visited.add(key);
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing manifest entry: ${key}`);
    graph.add(chunk.file);
    for (const css of chunk.css ?? []) graph.add(css);
    for (const dependency of chunk.imports ?? []) visit(dependency);
  }
  visit(root);
  const bytes = (
    await Promise.all(
      [...graph].map(async (file) => (await stat(resolve('apps/web/dist', file))).size),
    )
  ).reduce((sum, size) => sum + size, 0);
  console.log(
    `${bytes <= maximum ? 'PASS' : 'FAIL'} ${label} JS/CSS graph: ${bytes}/${maximum} bytes (${graph.size} assets)`,
  );
  if (bytes > maximum) failed = true;
}
// Baseline before Home splitting: 739822 decoded JS/CSS bytes, measured on
// the same production build. Preserve a material reduction, with headroom.
await checkGraph(portal, 'initial', 600_000);
await checkGraph(cad, 'CAD activity', 6_000);
if (failed) process.exit(1);
