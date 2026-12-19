/** Import the native constructor at its pinned revision. Keep binary CAD buffers outside
 * the JavaScript parser and downloads outside the rendering bundle. */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { format, resolveConfig } from 'prettier';

const checkout = resolve(process.argv[2]);
const revision = '9d5fdcbb93c1c218506fce6fa7d40175994a6fd5';
if (
  execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !==
  revision
)
  throw new Error('Expected ASA Robotics Studio ' + revision);
const root = fileURLToPath(new URL('../../', import.meta.url));
const dest = join(root, 'apps/web/src/robotics/assets/studio-constructor');
await mkdir(dest, { recursive: true });
const requireWeb = createRequire(join(root, 'apps/web/package.json'));
const requireVite = createRequire(requireWeb.resolve('vite'));
const esbuild = requireVite('esbuild');
// Node 24 also routes require.resolve through registered hooks.
const threeUrl = pathToFileURL(join(dirname(requireWeb.resolve('three')), 'three.module.js')).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'three')
      return {
        shortCircuit: true,
        url: threeUrl,
      };
    return next(specifier, context);
  },
});
const chunks = [];
let offset = 0;
const slices = new Map();
const encode = (key, value) => {
  if (Array.isArray(value) && ['positions', 'normals', 'indices'].includes(key) && value.length) {
    const bytes = Buffer.from((key === 'indices' ? Uint32Array : Float32Array).from(value).buffer);
    const digest = key + ':' + createHash('sha256').update(bytes).digest('hex');
    if (!slices.has(digest)) {
      slices.set(digest, offset);
      chunks.push(bytes);
      offset += bytes.length;
    }
    return { __studioBuffer: [slices.get(digest), value.length, key === 'indices'] };
  }
  return value;
};
const dataModules =
  /(?:asset-data|user-chassis|fabrication|battery-holder-prepared-v7|generated)\.js$/;
const keys = new Set([
  'importedCadModels',
  'userChassisModels',
  'CHASSIS_PROFILES',
  'fabricationModels',
  'PREPARED_18650_HOUSING_V7',
  'WHEEL_PLATE_MODELS_V21',
  'ROUND_V9_MODELS',
]);
const data = {};
// Deterministic buffer offsets, independent of esbuild's asynchronous traversal.
for (const name of [
  'src/asset-data',
  'src/user-chassis',
  'src/fabrication',
  'src/battery-holder-prepared-v7',
  'assets/round-v9/generated',
  'assets/wheel-v21/generated',
]) {
  const path = resolve(checkout, name + '.js'),
    module = await import(pathToFileURL(path));
  data[path] = Object.entries(module)
    .map(([key, value]) => {
      const packed = keys.has(key) ? JSON.stringify(value, encode) : '{}';
      return 'export const ' + key + '=unpack(' + packed + ');';
    })
    .join('\n');
}
const bundle = await esbuild.build({
  absWorkingDir: checkout,
  stdin: {
    contents: [
      "export {createRobotModel,buildComponentModel,getRobotPlacementOptions,resolvedPlacement,getRobotStability,getRobotPusherPose,studioRobotColors} from './src/robot-model.js';",
      "export {wheelPlateMounts} from './src/wheel-parts-v21.js';",
      "export {PART_CATALOG,SLOT_LABELS,getAssemblyIssues,normalizeRobot} from './src/catalog.js';",
      "export {getInstallationCompatibility,getStandardCompatibilityIssues} from './src/compatibility-v8.js';",
      "export {robotPresetConfig} from './src/robot-presets-v14.js';",
      "export {addModelEdges,updateModelEdges} from './src/model-edges.js';",
      "export {setGeometryBuffer} from 'studio:buffers';",
    ].join('\n'),
    resolveDir: checkout,
  },
  external: ['three', 'three/*'],
  bundle: true,
  format: 'esm',
  write: false,
  legalComments: 'inline',
  plugins: [
    {
      name: 'native-cad',
      setup(build) {
        build.onResolve({ filter: /^studio:buffers$/ }, () => ({
          path: 'buffers',
          namespace: 'studio',
        }));
        build.onLoad({ filter: /.*/, namespace: 'studio' }, () => ({
          contents:
            'let buffer;export function setGeometryBuffer(bytes){buffer=bytes;}export function unpack(value){if(value && typeof value==="object"){for(const [key,child] of Object.entries(value)){if(child?.__studioBuffer){const [offset,length,index]=child.__studioBuffer;Object.defineProperty(value,key,{configurable:true,enumerable:true,get(){if(!buffer)throw new Error("CAD buffers not loaded");const view=index?Array.from(new Uint32Array(buffer,offset,length)):new Float32Array(buffer,offset,length);Object.defineProperty(value,key,{enumerable:true,value:view});return view;}});}else unpack(child);}}return value;}',
        }));
        // Keep the renderer and inspector on the same mounting data, even before CAD loads.
        build.onLoad({ filter: /[\\/]wheel-parts-v21\.js$/ }, async ({ path }) => {
          const plate = await readFile(path, 'utf8');
          const previous = plate.match(/const previous=[^;]+;/)?.[0];
          const mounts = 'structuredClone([...previous,...data.mountingHoles])';
          if (!previous || !plate.includes(mounts))
            throw new Error('Unrecognised wheel plate data');
          return {
            contents: plate
              .replace(previous, '')
              .replace(mounts, 'wheelPlateMounts(spec.id)')
              .replace(
                'export function buildWheelPlateV21',
                `export function wheelPlateMounts(id) {
                  const key=keys[id], data=WHEEL_PLATE_MODELS_V21[key];
                  if (!data) return [];
                  ${previous.replace('spec.id', 'id')}
                  return ${mounts};
                }
                export function buildWheelPlateV21`,
              ),
            resolveDir: dirname(path),
          };
        });
        // Use the same mounting-frame calculation and palette for rendering and inspector edits.
        build.onLoad({ filter: /[\\/]robot-model\.js$/ }, async ({ path }) => ({
          contents:
            (await readFile(path, 'utf8'))
              .replace("material('#bac8d3'", 'material(studioRobotColors.metal')
              .replace("material('#29323c'", 'material(studioRobotColors.black')
              .replace("material('#30363c'", 'material(studioRobotColors.rubber')
              .replace(
                'const palette =',
                `export const studioRobotColors = Object.freeze({
                  black: '#29323c', rubber: '#30363c', outline: '#17212e', metal: '#bac8d3',
                });
                const palette =`,
              ) + '\nexport { resolvedPlacement };',
          resolveDir: dirname(path),
        }));
        build.onLoad({ filter: /[\\/]model-edges\.js$/ }, async ({ path }) => ({
          contents:
            "import {studioRobotColors} from './robot-model.js';\n" +
            (await readFile(path, 'utf8')).replace("'#17212e'", 'studioRobotColors.outline'),
          resolveDir: dirname(path),
        }));
        build.onLoad({ filter: dataModules }, ({ path }) => ({
          contents: "import {unpack} from 'studio:buffers';\n" + data[path],
          resolveDir: dirname(path),
        }));
      },
    },
  ],
});
async function writeSource(path, content) {
  await writeFile(path, await format(content, { ...(await resolveConfig(path)), filepath: path }));
}
const source = bundle.outputFiles[0].text
  .replaceAll(checkout.replaceAll('\\', '/'), 'asa-robotics-studio')
  .replace(/^\/\/ .*?reference-9d5fdcbb-src\//gm, '// Studio source: ');
await writeSource(
  join(dest, 'native.js'),
  '// ASA Robotics Studio ' +
    revision +
    '; regenerated by tools/robotics/import-studio-constructor.mjs.\n/* global atob, structuredClone */\n/* eslint-disable @typescript-eslint/no-unused-vars -- Generated from upstream modules, including their optional parameters. */\n' +
    source,
);
await writeFile(join(dest, 'geometry.bin.gz'), gzipSync(Buffer.concat(chunks), { level: 9 }));
const notices = await import(pathToFileURL(resolve(checkout, 'src/asset-data.js')));
await writeFile(join(dest, 'cad-notices.txt'), String(notices.cadAssetNotices).trimEnd() + '\n');
const { PART_CATALOG, SLOT_LABELS, kitParts } = await import(
  pathToFileURL(resolve(checkout, 'src/catalog.js'))
);
const { getInstallationCompatibility } = await import(
  pathToFileURL(resolve(checkout, 'src/compatibility-v8.js'))
);
const slots = {};
for (const id of ['user', 'round']) {
  const robot = { parts: kitParts(id) };
  // ASA multi-axle kits extend the stock Studio sockets.
  const motor = id === 'round' ? 'n20' : 'tt';
  slots[id] = {
    drivePack: [motor + '-4wd', motor + '-6wd'],
    ...Object.fromEntries(
      Object.keys(SLOT_LABELS).map((slot) => [
        slot,
        Object.values(PART_CATALOG)
          .filter(
            (part) =>
              part.slots.includes(slot) &&
              getInstallationCompatibility(robot, part, slot).allowed &&
              (slot !== 'chassis' || part.id === robot.parts.chassis),
          )
          .map((part) => part.id),
      ]),
    ),
  };
}
await writeSource(
  join(root, 'contexts/robotics/domain/studio-rover-slots.ts'),
  "// Generated from Studio standard installation compatibility.\nexport const roverSlots: Readonly<Record<'user' | 'round', Readonly<Record<string, readonly string[]>>>> = " +
    JSON.stringify(slots, null, 2) +
    ';\n',
);
