import type pg from 'pg';
import type { ModuleRegistry } from '@asa-lab/module-sdk';
import type { RoboticsProject } from '@asa-lab/robotics/document';
import {
  validatePublicProjectDisplayArtifact,
  publicCadArtifact,
  validateClassroomElectronicsSimulation,
  validateClassroomFreeElectronicsSimulation,
  type ClassroomFreeElectronicsSimulation,
  type ClassroomElectronicsSimulation,
  publicArduinoBlocks,
  PUBLIC_ELECTRONICS_PROPERTIES,
  PUBLIC_ELECTRONICS_EDITOR_PROPERTIES,
  publicElectronicsDeviceInputs,
  PUBLIC_THREE_D_NODE_FIELDS,
  PUBLIC_ROBOTICS_ROBOT_FIELDS,
  type PublicProjectDisplayArtifact,
  type PublicArtifactProvenance,
  type PublicArtifactViewerFamily,
} from '@asa-lab/contracts';
import { publicationError } from './public-projects.errors.js';
import { validationMessage } from './validation.js';

interface Source {
  publication_id: string;
  revision_id: string;
  revision_no: number;
  module_key: string;
  document_json: unknown;
}
type Adapter = (
  document: unknown,
  provenance: PublicArtifactProvenance,
) => PublicProjectDisplayArtifact | null;
const COMPONENT_KEYS = [
  'id',
  'kind',
  'componentTypeId',
  'variantId',
  'position',
  'value',
  'rotation',
  'name',
  'pinIds',
  'state',
] as const;
function pick(source: object, keys: readonly string[]) {
  const result: Record<string, unknown> = {};
  for (const key of keys)
    if (Object.hasOwn(source, key)) result[key] = (source as Record<string, unknown>)[key];
  return result;
}
function rawWithinBounds(value: unknown, cad = false): boolean {
  let count = 0;
  const seen = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > (cad ? 150000 : 70000) || depth > (cad ? 64 : 12)) throw Error();
    if (typeof v === 'string') {
      if (v.length > 524288) throw Error();
      return;
    }
    if (v === null || typeof v === 'boolean') return;
    if (typeof v === 'number' && Number.isFinite(v)) return;
    if (!v || typeof v !== 'object' || seen.has(v)) throw Error();
    seen.add(v);
    if (Object.getPrototypeOf(v) !== (Array.isArray(v) ? Array.prototype : Object.prototype))
      throw Error();
    for (const key of Reflect.ownKeys(v)) {
      if (Array.isArray(v) && key === 'length') continue;
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (typeof key !== 'string' || !d?.enumerable || !('value' in d)) throw Error();
      visit(d.value, depth + 1);
    }
  }
  try {
    visit(value, 0);
    return Buffer.byteLength(JSON.stringify(value)) <= 1048576;
  } catch {
    return false;
  }
}
function createElectronicsProjection(registry: ModuleRegistry, document: unknown) {
  if (!rawWithinBounds(document)) return null;
  const entry = registry.get('electronics');
  if (!entry?.provider) return null;
  const parsed = validationMessage(entry, document);
  if (!parsed.ok) return null;
  const source = parsed.document as {
    components: Record<string, unknown>[];
    connections: Record<string, unknown>[];
    simulation: { maxIterations: number };
  };
  const display = {
    capabilities: { readOnly: true, interactive: true, download: false },
    components: source.components.map((c) => {
      const component = pick(c, COMPONENT_KEYS);
      if (c.stateProperties && typeof c.stateProperties === 'object') {
        const visual = pick(c.stateProperties as Record<string, unknown>, [
          'mirrorX',
          'mirrorY',
          'pinLayout',
        ]);
        if (Object.keys(visual).length) component.visualProperties = visual;
      }
      return component;
    }),
    connections: source.connections.map((w) => pick(w, ['id', 'from', 'to', 'color', 'vertices'])),
  };
  const simulation = () => {
    // Unknown physical configuration fails closed to the inert V2 viewer.
    // Only explicitly classified editor metadata is omitted from execution.
    const simulationComponents = source.components.map((c, index) => {
      const component = {
        ...display.components[index],
        ...pick(c, [
          'electricalModelId',
          'electricalModelVersion',
          'modelProfileId',
          'modelProfileVersion',
          'wiperPosition',
          'holeBindings',
          'internalConnections',
        ]),
      };
      if (c.stateProperties && typeof c.stateProperties === 'object') {
        const properties = c.stateProperties as Record<string, unknown>;
        const physicalKeys = [
          ...PUBLIC_ELECTRONICS_PROPERTIES,
          ...publicElectronicsDeviceInputs(c.kind, c.componentTypeId),
        ];
        if (
          Object.keys(properties).some(
            (key) =>
              !physicalKeys.includes(key) && !PUBLIC_ELECTRONICS_EDITOR_PROPERTIES.includes(key),
          )
        )
          return null;
        const projected = pick(properties, physicalKeys);
        // Only the saved sketch may supply the read-only block graph.
        delete projected.arduinoBlocks;
        if (['blocks', 'blocks-text'].includes(String(properties.arduinoCodeMode))) {
          const blocks = publicArduinoBlocks(properties.arduinoWorkspace);
          if (blocks) projected.arduinoBlocks = blocks;
        }
        return { ...component, stateProperties: projected };
      }
      return component;
    });
    if (simulationComponents.some((component) => component === null)) return null;
    return {
      schemaVersion: 3,
      status: 'simulation',
      viewerFamily: 'electronics',
      ...display,
      solverIterations: source.simulation?.maxIterations,
      components: simulationComponents,
    };
  };
  return { display, simulation };
}

export function createClassroomElectronicsSimulation(
  registry: ModuleRegistry,
  document: unknown,
  submissionId: unknown,
  projectVersionId: unknown,
): ClassroomElectronicsSimulation | null {
  const projection = createElectronicsProjection(registry, document);
  const simulation = projection?.simulation();
  return simulation
    ? validateClassroomElectronicsSimulation({ submissionId, projectVersionId, simulation })
    : null;
}

export function createClassroomFreeElectronicsSimulation(
  registry: ModuleRegistry,
  document: unknown,
  projectId: string,
  revision: number,
): ClassroomFreeElectronicsSimulation | null {
  const simulation = createElectronicsProjection(registry, document)?.simulation();
  return simulation
    ? validateClassroomFreeElectronicsSimulation({ projectId, revision, simulation })
    : null;
}

/** Registry contains projection functions, never module execution or copy commands. */
export function createPublicArtifactAdapters(
  registry: ModuleRegistry,
): ReadonlyMap<string, Adapter> {
  return new Map<string, Adapter>([
    [
      'cad',
      (document, provenance) => {
        const entry = registry.get('cad');
        if (!entry?.provider || !rawWithinBounds(document, true)) return null;
        const parsed = validationMessage(entry, document);
        return parsed.ok ? publicCadArtifact(parsed.document, provenance) : null;
      },
    ],
    [
      'electronics',
      (document, provenance) => {
        const projection = createElectronicsProjection(registry, document);
        if (!projection) return null;
        const validated = validatePublicProjectDisplayArtifact({
          schemaVersion: 2,
          status: 'display',
          viewerFamily: 'electronics',
          provenance,
          ...projection.display,
        });
        if (!validated.ok) return null;
        const payload = projection.simulation();
        if (!payload) return validated.artifact;
        // Preserve public v3 wire format and provenance validation.
        const { schemaVersion, status, viewerFamily, ...display } = payload;
        const simulation = validatePublicProjectDisplayArtifact({
          schemaVersion,
          status,
          viewerFamily,
          provenance,
          ...display,
        });
        return simulation.ok ? simulation.artifact : validated.artifact;
      },
    ],
    [
      'three-d',
      (document, provenance) => {
        if (!rawWithinBounds(document)) return null;
        const entry = registry.get('three-d');
        if (!entry?.provider) return null;
        const parsed = validationMessage(entry, document);
        if (!parsed.ok) return null;
        const source = parsed.document as { nodes: Record<string, unknown>[] };
        const result = validatePublicProjectDisplayArtifact({
          schemaVersion: 4,
          status: 'display',
          viewerFamily: 'three-d',
          provenance,
          capabilities: { readOnly: true, interactive: true, download: false },
          units: 'mm',
          nodes: source.nodes.map((node) => pick(node, PUBLIC_THREE_D_NODE_FIELDS)),
        });
        return result.ok ? result.artifact : null;
      },
    ],
    [
      'robotics',
      (document, provenance) => {
        if (!rawWithinBounds(document)) return null;
        const entry = registry.get('robotics');
        if (!entry?.provider) return null;
        const parsed = validationMessage(entry, document);
        if (!parsed.ok) return null;
        const source = parsed.document as RoboticsProject;
        const { world } = source;
        // The canonical provider validates the whole saved project. Only source geometry
        // crosses this boundary, never its circuit, programs, bindings or physical state.
        const result = validatePublicProjectDisplayArtifact({
          schemaVersion: source.schemaVersion === 3 ? 6 : 5,
          status: 'display',
          viewerFamily: 'robotics',
          provenance,
          capabilities: { readOnly: true, interactive: true, download: false },
          world: {
            field: {
              ...pick(world.field, ['widthMeters', 'heightMeters', 'gridMeters']),
              ...(source.schemaVersion === 3
                ? {
                    surface: world.field.surface,
                    tiles: pick(world.field.tiles!, ['enabled', 'sizeMeters']),
                    bodies: world.field.bodies!.map((body) =>
                      pick(body, [
                        'id',
                        'label',
                        'kind',
                        'xMeters',
                        'yMeters',
                        'headingRadians',
                        'heightMeters',
                        ...(body.kind === 'can'
                          ? ['radiusMeters']
                          : ['widthMeters', 'depthMeters']),
                      ]),
                    ),
                  }
                : {}),
              obstacles: world.field.obstacles.map((wall) =>
                pick(wall, [
                  'id',
                  'label',
                  'xMeters',
                  'yMeters',
                  'widthMeters',
                  'heightMeters',
                  'headingRadians',
                ]),
              ),
              balls: world.field.balls.map((ball) =>
                pick(ball, ['id', 'label', 'xMeters', 'yMeters', 'radiusMeters']),
              ),
              floorMarks: world.field.floorMarks.map((mark) => ({
                ...pick(mark, ['id', 'label', 'kind', 'color', 'widthMeters']),
                ...(mark.kind === 'line' || mark.kind === 'curve'
                  ? {
                      start: pick(mark.start, ['xMeters', 'yMeters']),
                      end: pick(mark.end, ['xMeters', 'yMeters']),
                      ...(mark.kind === 'curve'
                        ? { control: pick(mark.control, ['xMeters', 'yMeters']) }
                        : {}),
                    }
                  : pick(mark, ['xMeters', 'yMeters', 'heightMeters'])),
              })),
            },
            robot: pick(world.robot, PUBLIC_ROBOTICS_ROBOT_FIELDS),
            initialPose: pick(world.initialPose, ['xMeters', 'yMeters', 'headingRadians']),
          },
        });
        return result.ok ? result.artifact : null;
      },
    ],
  ]);
}
function fallback(source: Source): PublicProjectDisplayArtifact {
  const family = ['electronics', 'three-d', 'cad', 'blocks', 'robotics'].includes(source.module_key)
    ? source.module_key
    : null;
  return {
    schemaVersion: 1,
    provenance: {
      publicationId: source.publication_id,
      revisionNumber: Number(source.revision_no),
    },
    capabilities: { readOnly: true, interactive: false, download: false },
    ...(family
      ? {
          status: 'static-only',
          viewerFamily: family as PublicArtifactViewerFamily,
          reason: 'viewer-not-available',
        }
      : { status: 'unsupported', viewerFamily: null, reason: 'unsupported-module' }),
  };
}
/** Per-controller bounded cache contains ONLY validated public projections. No raw source persists. */
export class PublicArtifactService {
  private readonly cache = new Map<
    string,
    { artifact: PublicProjectDisplayArtifact; bytes: number }
  >();
  private bytes = 0;
  private active = 0;
  private readonly waiting: Array<{ grant: () => void; timer: ReturnType<typeof setTimeout> }> = [];
  private acquire(): Promise<void> {
    if (this.active < 8) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiting.length >= 64)
      return Promise.reject(
        publicationError('database_unavailable', 'Просмотр временно недоступен.', 503),
      );
    return new Promise((resolve, reject) => {
      const entry = {
        grant: resolve,
        timer: setTimeout(() => {
          const index = this.waiting.indexOf(entry);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(publicationError('database_unavailable', 'Просмотр временно недоступен.', 503));
        }, 5000),
      };
      this.waiting.push(entry);
    });
  }
  private release(): void {
    const next = this.waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.grant();
    } else this.active--;
  }
  private readonly adapters: ReadonlyMap<string, Adapter>;
  constructor(registry: ModuleRegistry) {
    this.adapters = createPublicArtifactAdapters(registry);
  }
  async read(
    pool: pg.Pool,
    publicationId: string,
    revisionId: string,
  ): Promise<PublicProjectDisplayArtifact> {
    await this.acquire();
    try {
      // Always freshly authorize exact current immutable revision, including cache hits.
      const result = await pool.query<Source>(
        'SELECT * FROM public.public_project_artifact_document($1,$2)',
        [publicationId, revisionId],
      );
      const source = result.rows[0];
      if (!source) throw publicationError('not_available', 'Публикация недоступна.', 404);
      if (source.publication_id !== publicationId || source.revision_id !== revisionId)
        throw publicationError('not_available', 'Публикация недоступна.', 404);
      const key = publicationId + ':' + revisionId;
      const hit = this.cache.get(key);
      if (hit) return hit.artifact;
      let artifact: PublicProjectDisplayArtifact = fallback(source);
      try {
        artifact =
          this.adapters.get(source.module_key)?.(source.document_json, {
            publicationId,
            revisionNumber: Number(source.revision_no),
          }) ?? artifact;
      } catch {
        /* Safe cover fallback; never expose parser input/errors. */
      }
      const validated = validatePublicProjectDisplayArtifact(artifact);
      if (!validated.ok) throw publicationError('not_available', 'Публикация недоступна.', 404);
      const bytes = Buffer.byteLength(JSON.stringify(validated.artifact));
      while (this.cache.size >= 32 || this.bytes + bytes > 4194304) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.bytes -= this.cache.get(oldest)!.bytes;
        this.cache.delete(oldest);
      }
      this.cache.set(key, { artifact: validated.artifact, bytes });
      this.bytes += bytes;
      return validated.artifact;
    } finally {
      this.release();
    }
  }
}
