import { isPlainObject } from './validation.js';

export type ImportBudget = { triangles: number; step: number };
const maxTriangles = 16384;
const maxStepBytes = 4 * 1024 * 1024;

function triples(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 12 &&
    value.length <= maxTriangles * 3 &&
    value.length % 3 === 0 &&
    value.every(Number.isFinite)
  );
}

export function validImport(source: unknown, budget: ImportBudget) {
  if (!isPlainObject(source)) return false;
  if (source.format === 'step') {
    const text = source.text;
    if (
      typeof text !== 'string' ||
      !text.startsWith('ISO-10303-21;') ||
      !text.endsWith('END-ISO-10303-21;')
    )
      return false;
    const bytes = Buffer.byteLength(text, 'utf8');
    budget.step += bytes;
    return bytes <= maxStepBytes && budget.step <= 2 * maxStepBytes;
  }
  const { vertices, indices } = source;
  if (
    (source.format !== 'stl' && source.format !== 'obj') ||
    !triples(vertices) ||
    !triples(indices)
  )
    return false;
  budget.triangles += indices.length / 3;
  return (
    budget.triangles <= maxTriangles &&
    vertices.every((n) => Math.abs(n) <= 100000) &&
    indices.every(
      (n, i) =>
        Number.isInteger(n) &&
        n >= 0 &&
        n < vertices.length / 3 &&
        (i % 3 !== 0 ||
          (n !== indices[i + 1] && n !== indices[i + 2] && indices[i + 1] !== indices[i + 2])),
    )
  );
}
