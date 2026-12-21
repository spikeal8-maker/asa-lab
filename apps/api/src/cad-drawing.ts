import { id, records, references, type RecordValue } from './cad-document.js';
import { isPlainObject } from './validation.js';

// Structural v4 DraftEntity grammar. The editor owns geometry, constraint
// residuals and recomputation. Recovery/history data is retained verbatim.
const sizes = new Map(
  Object.entries({
    point: 1,
    text: 1,
    radius: 1,
    diameter: 1,
    line: 2,
    axis: 2,
    rectangle: 2,
    polygon: 2,
    circle: 2,
    ellipse: 2,
    arc: 3,
    linear: 3,
    angular: 4,
    leader: 2,
    polyline: 0,
  }),
);
const oneOf = (v: unknown, values: string[]) => id(v) && values.includes(v);
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const short = (s: unknown) => typeof s === 'string' && s.length <= 240;
const point = (v: unknown) =>
  Array.isArray(v) && v.length === 2 && v.every((n) => finite(n) && Math.abs(n) <= 1e6);

function lettering(v: unknown) {
  return (
    v === undefined ||
    (isPlainObject(v) &&
      (v.face === undefined || oneOf(v.face, ['A', 'B', 'sans'])) &&
      (v.height === undefined ||
        (finite(v.height) && [1.8, 2.5, 3.5, 5, 7, 10, 14, 20, 28, 40].includes(v.height))) &&
      (v.align === undefined || oneOf(v.align, ['start', 'middle', 'end'])) &&
      (v.rotation === undefined || (finite(v.rotation) && Math.abs(v.rotation) <= 360)) &&
      (v.upright === undefined || typeof v.upright === 'boolean'))
  );
}

function stamp(v: unknown) {
  return (
    isPlainObject(v) &&
    [v.designation, v.name, v.author, v.checked, v.material, v.group].every(short) &&
    (v.form === undefined || oneOf(v.form, ['1', '2a'])) &&
    (v.fields === undefined || (isPlainObject(v.fields) && Object.values(v.fields).every(short))) &&
    (v.lettering === undefined ||
      (isPlainObject(v.lettering) && Object.values(v.lettering).every(lettering)))
  );
}

function entity(v: RecordValue, layers: Set<string>) {
  const size = id(v.type) ? sizes.get(v.type) : undefined;
  if (
    size === undefined ||
    !oneOf(v.style, ['main', 'thin', 'dashed', 'center', 'auxiliary']) ||
    !Array.isArray(v.points) ||
    (size ? v.points.length !== size : v.points.length < 2) ||
    !v.points.every(point) ||
    !lettering(v.lettering) ||
    (v.measure !== undefined && !isPlainObject(v.measure)) ||
    (v.layer !== undefined && (!id(v.layer) || !layers.has(v.layer))) ||
    (v.direction !== undefined && !oneOf(v.direction, ['aligned', 'horizontal', 'vertical'])) ||
    [v.hatch, v.solid, v.centerMark].some((x) => x !== undefined && typeof x !== 'boolean')
  )
    return false;
  if (
    v.type === 'polygon' &&
    (!Number.isInteger(v.sides) || Number(v.sides) < 3 || Number(v.sides) > 120)
  )
    return false;
  if (v.type === 'text' || v.type === 'leader') return id(v.text) && short(v.text);
  return true;
}

function sheet(s: RecordValue, seen: Set<string>) {
  if (
    typeof s.name !== 'string' ||
    !oneOf(s.format, ['A0', 'A1', 'A2', 'A3', 'A4']) ||
    !oneOf(s.orientation, ['portrait', 'landscape']) ||
    !finite(s.scale) ||
    s.scale < 0.001 ||
    s.scale > 1000 ||
    !stamp(s.stamp)
  )
    return false;
  const layers = new Set(['Основной']);
  if (
    s.layers !== undefined &&
    (!Array.isArray(s.layers) ||
      !s.layers.every((layer: unknown) => {
        if (
          !isPlainObject(layer) ||
          !id(layer.name) ||
          layer.name.length > 64 ||
          layers.has(layer.name) ||
          typeof layer.visible !== 'boolean'
        )
          return false;
        layers.add(layer.name);
        return true;
      }))
  )
    return false;
  if (!records(s.entities, (item) => entity(item, layers), seen)) return false;
  const entities = new Map(s.entities.map((item) => [item.id, item.type]));
  for (const e of s.entities) {
    if (e.type === 'diameter' || e.type === 'radius') {
      if (!oneOf(entities.get(e.source), ['circle', 'arc'])) return false;
    } else if (e.source !== undefined) return false;
    if (
      e.links !== undefined &&
      (!oneOf(e.type, ['linear', 'angular']) ||
        !Array.isArray(e.links) ||
        e.links.length !== (e.points as unknown[]).length - 1 ||
        !e.links.every(
          (link: unknown) =>
            link === null || (isPlainObject(link) && entities.has(link.id) && id(link.role)),
        ))
    )
      return false;
  }
  if (
    s.equations !== undefined &&
    (!isPlainObject(s.equations) ||
      !Array.isArray(s.equations.rules) ||
      s.equations.rules.length > 3000 ||
      !s.equations.rules.every(
        (r: unknown) =>
          isPlainObject(r) &&
          id(r.kind) &&
          Array.isArray(r.ids) &&
          r.ids.every((i) => entities.has(i)),
      ))
  )
    return false;
  if (
    s.track !== undefined &&
    (!isPlainObject(s.track) ||
      !Array.isArray(s.track.steps) ||
      !Number.isInteger(s.track.cursor) ||
      Number(s.track.cursor) < 0 ||
      Number(s.track.cursor) > s.track.steps.length)
  )
    return false;
  return [s.patterns, s.features, s.repeats].every(
    (list) => list === undefined || (Array.isArray(list) && list.every(isPlainObject)),
  );
}

export function validDrawing(value: RecordValue) {
  const seen = new Set<string>();
  return (
    references(value.modelReferences) &&
    records(value.sheets, (s) => sheet(s, seen), seen) &&
    value.sheets.length > 0
  );
}
