import { parseThreeDDocument, type ThreeDNode } from '@asa-lab/three-d';
import { cadModule } from './cad-module.js';
import { emptyCadDocument } from './cad-document.js';
import { legacyFacets, legacyText, unsupported } from './cad-legacy-facets.js';
export { UnsupportedLegacyModel } from './cad-legacy-facets.js';

type Vec = [number, number, number];
type Basis = [Vec, Vec, Vec];
type Group = {
  id: string;
  name: string;
  color: string;
  mode: 'group' | 'common' | 'union';
  children: Block[];
  transparent?: boolean;
  opacity?: number;
};
type Block = ReturnType<typeof block>;

// Three.js uses intrinsic XYZ angles with Y up. CAD uses Z up. Convert both
// ends of the rotation (the local axes and the world frame) by (x,-z,y).
function basisOf({ rotation, scale }: ThreeDNode['transform']): Basis {
  const radians = Math.PI / 180;
  const [x, y, z] = [rotation.x, rotation.y, rotation.z].map((a) => a * radians);
  const [a, b, c, d, e, f] = [
    Math.cos(x),
    Math.sin(x),
    Math.cos(y),
    Math.sin(y),
    Math.cos(z),
    Math.sin(z),
  ];
  const u: Vec = [c * e, a * d * e - b * f, a * f + b * d * e];
  const v: Vec = [-d, a * c, b * c];
  const w: Vec = [-c * f, -b * e - a * d * f, a * e - b * d * f];
  // Every supported profile is symmetric in its legacy X direction. For
  // mirrored scales, choose that sign so that CAD still gets a direct frame.
  const sy = Math.sign(scale.y),
    sz = Math.sign(scale.z);
  const signed = (axis: Vec, sign: number): Vec => [axis[0] * sign, axis[1] * sign, axis[2] * sign];
  return [signed(u, sy * sz), signed(v, sz), signed(w, sy)];
}

// Earlier checkpoints used analytic revolutions. Replay only their original
// conversion on verification, never upgrade the first checkpoint in place.
function originalProfile(node: ThreeDNode, width: number, notes: Set<string>) {
  const { primitive, parameters: p, sides } = node;
  if (node.bevel !== 0) unsupported('Скругления старого редактора нельзя воспроизвести точно.');
  if (primitive === 'box' || primitive === 'roof' || primitive === 'wedge')
    return { kind: primitive, wall: 1 };
  if (primitive === 'polygon' || (primitive === 'cylinder' && sides < 16)) {
    const kind = new Map([
      [3, 'triangle'],
      [4, 'diamond'],
      [5, 'pentagon'],
      [6, 'hexagon'],
      [8, 'octagon'],
    ]).get(sides);
    if (!kind) unsupported('Такое число граней призмы пока не поддерживается.');
    return { kind, wall: 1, reverse: sides % 2 !== 0 };
  }
  if (!['cylinder', 'sphere', 'half-sphere', 'cone', 'torus', 'tube', 'ring'].includes(primitive))
    unsupported('Нет точного соответствия для фигуры «' + primitive + '».');
  if (primitive === 'cone' && p.topRadius !== 0)
    unsupported('Усечённый конус пока не поддерживается.');
  const segments =
    primitive === 'sphere' ? Math.min(64, p.steps) : primitive === 'torus' ? p.steps : sides;
  if (
    segments < 16 ||
    segments % 4 !== 0 ||
    (primitive === 'torus' && (sides < 12 || sides % 4 !== 0))
  )
    unsupported('Слишком грубая или несимметричная сетка тела вращения.');
  let wall = 1;
  if (primitive === 'torus') wall = (width * p.tubeRadius) / (p.radius + p.tubeRadius);
  if (primitive === 'ring') wall = width * 0.24;
  if (primitive === 'tube') wall = width * 0.5 * Math.min(0.98, p.wallThickness / p.radius);
  if (['tube', 'torus', 'ring'].includes(primitive) && (wall < 0.01 || 2 * wall >= width))
    unsupported('Толщина стенки не укладывается в пределы CAD.');
  notes.add('Тела вращения станут гладкими поверхностями CAD с теми же номинальными размерами.');
  const kind = primitive === 'ring' ? 'torus' : primitive === 'half-sphere' ? 'dome' : primitive;
  return { kind, wall, round: true };
}

type Conversion = { version: 1 | 2; notes: Set<string>; faces: number };
function block(node: ThreeDNode, state: Conversion) {
  const { notes } = state;
  const { position, scale } = node.transform;
  let width = node.dimensions.width * Math.abs(scale.x);
  let length = node.dimensions.depth * Math.abs(scale.z);
  const height = node.dimensions.height * Math.abs(scale.y);
  if (![width, length, height].every((v) => v >= 0.01 && v <= 100000))
    unsupported('Проверьте размеры и масштаб в исходнике.');
  const mirrored = scale.x * scale.y * scale.z < 0;
  const native =
    node.primitive === 'roof' ||
    node.primitive === 'wedge' ||
    (node.primitive === 'box' && node.bevel === 0) ||
    ((node.primitive === 'cylinder' || node.primitive === 'polygon') &&
      node.bevel === 0 &&
      [3, 4, 5, 6, 8].includes(node.sides));
  const {
    kind,
    wall,
    round,
    reverse,
    extra,
  }: {
    kind: string;
    wall: number;
    round?: boolean;
    reverse?: boolean;
    extra?: Record<string, unknown>;
  } =
    state.version === 1 || native
      ? originalProfile(node, width, notes)
      : node.primitive === 'text'
        ? { kind: 'text', wall: 1, extra: legacyText(node, mirrored) }
        : node.primitive === 'round-roof' && node.sides % 2 === 0
          ? { kind: 'roundRoof', wall: 1, extra: { segments: node.sides } }
          : {
              kind: 'imported',
              wall: 1,
              extra: { source: legacyFacets(node, mirrored, notes, state) },
            };
  const axes = basisOf(node.transform);
  let [u, v] = axes;
  const w = axes[2];
  const negate = ([x, y, z]: Vec): Vec => [-x, -y, -z];
  // The old wedge rises towards +Z, while a CAD wedge rises towards -X.
  if (kind === 'wedge' || kind === 'roundRoof') {
    [u, v] = [v, negate(u)];
    [width, length] = [length, width];
  } else if (reverse) {
    [u, v] = [negate(u), negate(v)];
  }
  const basis: Basis = [u, v, w];
  if (!basis.every((axis) => Math.abs(Math.hypot(...axis) - 1) < 1e-8))
    unsupported('Недопустимое преобразование координат.');
  // All legacy primitives are centred. In CAD the point is the centre of
  // the bottom face, even on a tilted workplane.
  const x = position.x - (w[0] * height) / 2,
    y = -position.z - (w[1] * height) / 2,
    z = position.y - (w[2] * height) / 2;
  if (![x, y, z].every((n) => Math.abs(n) <= 100000))
    unsupported('Координаты фигуры выходят за пределы CAD.');
  if (state.version === 1 && node.opacity !== 1 && node.opacity !== 0.45 && node.opacity !== 0.38)
    unsupported('Нестандартная прозрачность пока не поддерживается.');
  if (state.version === 1 && node.opacity === 0.45)
    notes.add('Прозрачные фигуры используют уровень прозрачности CAD.');
  return {
    id: node.id,
    name: node.name,
    color: node.color,
    hidden: !node.visible,
    locked: node.locked,
    transparent: node.opacity < 1,
    ...(state.version === 2 && node.opacity < 1 ? { opacity: node.opacity } : {}),
    z,
    shape: {
      kind,
      cut: node.operation === 'hole',
      x,
      y,
      width,
      length,
      height,
      angle: 0,
      wall,
      basis,
      ...(round ? { independent: true } : {}),
      ...extra,
    },
  };
}

function objectsOf(nodes: readonly ThreeDNode[], state: Conversion) {
  const roots: (Block | Group)[] = [];
  const groups = new Map<string, Group>();
  const ids = new Set(nodes.map((n) => n.id));
  for (const node of nodes) {
    if (node.id.length > 120 || !node.id.trim() || node.name.length > 96 || !node.name.trim())
      unsupported('Недопустимая длина имени или идентификатора фигуры.');
    const item = block(node, state);
    const id = node.groupId ?? node.bundleId;
    if (!id) {
      roots.push(item);
      continue;
    }
    if (node.groupId && node.bundleId) unsupported('Пересекающиеся группы пока не поддерживаются.');
    if (node.groupId && (!node.visible || (item.shape.cut && node.groupOperation !== 'difference')))
      unsupported(
        'Такую комбинацию скрытых тел или отверстий в булевой группе нельзя перенести точно.',
      );
    const mode = node.bundleId
      ? 'group'
      : node.groupOperation === 'intersection'
        ? 'common'
        : 'union';
    let group = groups.get(id);
    if (!group) {
      if (ids.has(id) || id.length > 120 || !id.trim())
        unsupported('Некорректный идентификатор группы.');
      ids.add(id);
      group = {
        id,
        mode,
        name:
          mode === 'group'
            ? 'Группа'
            : mode === 'common'
              ? 'Пересечение'
              : node.groupOperation === 'difference'
                ? 'Вычитание'
                : 'Объединение',
        color: item.color,
        children: [],
      };
      groups.set(id, group);
      roots.push(group);
    }
    if (group.mode !== mode) unsupported('В документе есть несовместимые группы.');
    group.children.push(item);
  }
  if (ids.size > 600) unsupported('В документе больше 600 объектов с учётом групп.');
  for (const group of groups.values()) {
    if (group.mode === 'group') continue;
    const body = group.children.find((child) => !child.shape.cut);
    if (!body) unsupported('Для булевой операции нужно хотя бы одно тело.');
    group.color = body.color;
    group.transparent = body.transparent;
    if (body.opacity !== undefined) group.opacity = body.opacity;
  }
  return roots;
}

// A stable destination id lets verification independently rebuild the exact
// initial document, without consulting the user's current CAD geometry.
export function convertLegacyModel(
  input: unknown,
  title: string,
  cadProjectId: string,
  version: 1 | 2 = 2,
) {
  const parsed = parseThreeDDocument(input);
  if (!parsed.ok) unsupported(parsed.message);
  const notes = new Set<string>();
  const objects = objectsOf(parsed.value.nodes, { version, notes, faces: 0 });
  const document = {
    ...emptyCadDocument('part', 'vassalite'),
    ...(version === 2 ? { metadata: { cadEditor: 'vassalite', legacyGeometry: 2 } } : {}),
    documentId: 'doc_' + cadProjectId,
    title,
    features: objects.length
      ? [
          {
            id: 'feature_' + cadProjectId,
            type: 'objects',
            name: 'Объекты ASA 3D',
            parameters: { objects },
            inputReferences: [],
            suppressed: false,
          },
        ]
      : [],
    bodies: objects.length ? [{ id: 'body_' + cadProjectId, name: 'Объекты', visible: true }] : [],
  };
  const provider = cadModule(true).provider!;
  const result = provider.validate(document);
  if (!result.ok) unsupported('ASA-CAD отклонил полученную деталь.');
  return { document, descriptor: provider.createPreview(result.payload), notes: [...notes] };
}
