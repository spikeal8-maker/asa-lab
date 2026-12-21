import { createHash, randomUUID } from 'node:crypto';
import { isPlainObject } from './validation.js';

export type RecordValue = Record<string, unknown>;
type Kind = 'part' | 'assembly' | 'drawing';
type Editor = 'kompas' | 'fusion' | 'vassalite';
type Base = RecordValue & { documentId: string; metadata: RecordValue };
export type CadDocument = Base &
  (
    | { kind: 'part'; sketches: RecordValue[]; features: RecordValue[] }
    | { kind: 'assembly'; occurrences: RecordValue[] }
    | { kind: 'drawing'; sheets: Array<RecordValue & { entities: RecordValue[] }> }
  );

const titles = { part: 'Деталь', assembly: 'Сборка', drawing: 'Чертёж' };

export function cadEditor(kind: Kind, editor: unknown): Editor | null {
  if (editor === undefined) return kind === 'part' ? 'vassalite' : 'kompas';
  if (
    editor === 'kompas' ||
    (editor === 'fusion' && kind !== 'assembly') ||
    (editor === 'vassalite' && kind === 'part')
  )
    return editor;
  return null;
}

// A derived drawing or part is created atomically from a validated snapshot.
// No relationship is resolved here. Only the caller's supplied geometry is used.
// The server-generated document identity stays outside the retry key.
export function cadTemplate(options: unknown, accepts?: (document: unknown) => boolean) {
  if (!isPlainObject(options)) return null;
  const kind = options.cadKind === undefined ? 'part' : options.cadKind;
  if (kind !== 'part' && kind !== 'assembly' && kind !== 'drawing') return null;
  const editor = cadEditor(kind, options.cadEditor);
  if (!editor) return null;
  if (options.cadDocument !== undefined) {
    const input = options.cadDocument;
    if (!validCadBase(input) || input.kind !== kind || !accepts?.(input)) return null;
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return {
      templateId: kind + ':' + editor + ':' + digest,
      defaultProjectTitlePrefix: titles[kind],
      createEmptyProject: () => ({
        ...input,
        documentId: 'doc_' + randomUUID(),
        metadata: { ...input.metadata, cadEditor: editor },
      }),
    };
  }
  return {
    ...(kind === 'part' && editor === 'vassalite' ? {} : { templateId: kind + ':' + editor }),
    defaultProjectTitlePrefix: titles[kind],
    createEmptyProject: () => emptyCadDocument(kind, editor),
  };
}

export function emptyCadDocument(
  kind: Kind = 'part',
  editor: Editor = kind === 'part' ? 'vassalite' : 'kompas',
): CadDocument {
  const base = {
    schemaVersion: 4,
    engineVersion: '0.1.0-m1',
    documentId: 'doc_' + randomUUID(),
    title: titles[kind],
    units: 'mm',
    metadata: { cadEditor: editor },
    linkedDocuments: [],
  };
  switch (kind) {
    case 'part':
      return {
        ...base,
        kind,
        origin: { planes: ['XY', 'XZ', 'YZ'] },
        variables: {},
        sketches: [],
        constraints: [],
        dimensions: [],
        features: [],
        bodies: [],
        stableReferences: [],
      };
    case 'assembly':
      return { ...base, kind, variables: {}, occurrences: [], mates: [], stableReferences: [] };
    case 'drawing':
      return {
        ...base,
        kind,
        modelReferences: [],
        sheets: [
          {
            id: 'sheet_' + randomUUID(),
            name: 'Лист 1',
            format: 'A4',
            orientation: 'landscape',
            scale: 1,
            stamp: {
              designation: '',
              name: base.title,
              author: '',
              checked: '',
              material: '',
              group: '',
            },
            entities: [],
          },
        ],
      };
  }
}

export const id = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
export const references = (v: unknown) =>
  Array.isArray(v) && v.every((r: unknown) => isPlainObject(r) && id(r.documentId));

export function records(
  value: unknown,
  valid: (item: RecordValue) => boolean,
  seen = new Set<string>(),
): value is RecordValue[] {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => {
      if (!isPlainObject(item) || !id(item.id) || seen.has(item.id)) return false;
      seen.add(item.id);
      return valid(item);
    })
  );
}

export function validCadBase(value: unknown): value is Base & { kind: Kind } {
  return (
    isPlainObject(value) &&
    (value.kind === 'part' || value.kind === 'drawing' || value.kind === 'assembly') &&
    value.schemaVersion === 4 &&
    value.units === 'mm' &&
    id(value.documentId) &&
    id(value.engineVersion) &&
    typeof value.title === 'string' &&
    isPlainObject(value.metadata) &&
    !!cadEditor(value.kind, value.metadata.cadEditor) &&
    references(value.linkedDocuments)
  );
}

export function cadPreview(document: CadDocument) {
  const summary =
    document.kind === 'drawing'
      ? 'Листов: ' +
        document.sheets.length +
        ' · Объектов: ' +
        document.sheets.reduce((n, s) => n + s.entities.length, 0)
      : document.kind === 'assembly'
        ? 'Компонентов: ' + document.occurrences.length
        : 'Эскизов: ' + document.sketches.length + ' · Операций: ' + document.features.length;
  return {
    kind: document.kind === 'drawing' ? ('drawing' as const) : ('scene' as const),
    summary,
    cadKind: document.kind,
    cadEditor: cadEditor(document.kind, document.metadata.cadEditor),
  };
}
