import { createHash } from 'node:crypto';

/** Server-generated export descriptor. Payload bytes are stored separately by content digest. */
export type TransferArchiveScope = Readonly<{
  requestId: string;
  sourceTenantId: string;
  sourceClassroomId: string;
  sourceSeatId: string;
  destinationTenantId: string;
  destinationClassroomId: string;
}>;

export type TransferRecordKind = 'grade' | 'result' | 'project' | 'essay' | 'file' | 'quiz';
type ArchivedRecord = Readonly<{
  kind: TransferRecordKind;
  sourceRecordId: string;
  byteLength: number;
  sha256: string;
}>;

type SourceRecord = Readonly<{
  tenantId: string;
  classroomId: string;
  seatId: string;
  kind: TransferRecordKind;
  id: string;
  payload: Uint8Array;
}>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const kinds = new Set(['grade', 'result', 'project', 'essay', 'file', 'quiz']);
const fields = [
  'requestId',
  'sourceTenantId',
  'sourceClassroomId',
  'sourceSeatId',
  'destinationTenantId',
  'destinationClassroomId',
] as const;

function validateScope(scope: TransferArchiveScope) {
  if (
    fields.some((key) => typeof scope[key] !== 'string' || !uuid.test(scope[key])) ||
    scope.sourceTenantId === scope.destinationTenantId
  )
    throw new Error('Invalid cross-school transfer scope');
  return Object.fromEntries(fields.map((key) => [key, scope[key]]));
}

function hash(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

function manifest(scope: TransferArchiveScope, records: ArchivedRecord[]) {
  const validatedScope = validateScope(scope);
  const seen = new Set<string>();
  for (const record of records) {
    const key = record.kind + '/' + record.sourceRecordId;
    if (
      !kinds.has(record.kind) ||
      !uuid.test(record.sourceRecordId) ||
      !Number.isSafeInteger(record.byteLength) ||
      record.byteLength < 0 ||
      !digest.test(record.sha256) ||
      seen.has(key)
    )
      throw new Error('Invalid archive record');
    seen.add(key);
  }
  records.sort((a, b) => {
    const left = a.kind + '/' + a.sourceRecordId;
    const right = b.kind + '/' + b.sourceRecordId;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return JSON.stringify({ version: 1, scope: validatedScope, records });
}

export function createSchoolTransferManifest(
  scope: TransferArchiveScope,
  source: Iterable<SourceRecord>,
) {
  const records: ArchivedRecord[] = [];
  for (const item of source) {
    if (
      item.tenantId !== scope.sourceTenantId ||
      item.classroomId !== scope.sourceClassroomId ||
      item.seatId !== scope.sourceSeatId
    )
      throw new Error('Archive record outside selected student');
    records.push({
      kind: item.kind,
      sourceRecordId: item.id,
      byteLength: item.payload.byteLength,
      sha256: hash(item.payload),
    });
  }
  return sealSchoolTransferManifest(scope, records);
}

export function sealSchoolTransferManifest(scope: TransferArchiveScope, records: ArchivedRecord[]) {
  const json = manifest(scope, records);
  return { json, sha256: hash(json) };
}

/** trustedDigest must come from the server-side accepted request, never from the importer. */
export function readSchoolTransferManifest(
  json: string,
  trustedDigest: string,
  scope: TransferArchiveScope,
): readonly ArchivedRecord[] {
  if (hash(json) !== trustedDigest) throw new Error('Archive digest mismatch');
  const data = JSON.parse(json);
  if (data?.version !== 1 || !Array.isArray(data.records))
    throw new Error('Unknown archive version');
  const records = data.records.map((r: ArchivedRecord) => ({
    kind: r.kind,
    sourceRecordId: r.sourceRecordId,
    byteLength: r.byteLength,
    sha256: r.sha256,
  }));
  if (manifest(scope, records) !== json)
    throw new Error('Non-canonical archive or incorrect destination');
  return records;
}

export function checkTransferPayload(record: ArchivedRecord, payload: Uint8Array) {
  if (record.byteLength !== payload.byteLength || hash(payload) !== record.sha256)
    throw new Error('Archive payload mismatch');
}
