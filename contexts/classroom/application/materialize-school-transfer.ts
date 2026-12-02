import { createHash } from 'node:crypto';
import {
  sealSchoolTransferManifest,
  type TransferArchiveScope,
  type TransferRecordKind,
} from './school-transfer-archive.js';

type ScopeRow = Readonly<{ tenantId: string; classroomId: string; seatId: string; id: string }>;
type BlobDescriptor = Readonly<{
  id: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  sha256: string;
}>;
type ArchiveSource = ScopeRow &
  (
    | { kind: 'file'; attemptId: string; file: BlobDescriptor }
    | { kind: 'essay'; text: string; sha256: string }
    | { kind: 'grade'; value: number | null; revision: number; title: string; recordedAt: string }
    | { kind: 'result'; percentageBasisPoints: number | null; title: string; recordedAt: string }
    | {
        kind: 'project';
        projectId: string;
        versionId: string | null;
        moduleKey: string;
        revision: number;
        title: string;
      }
  );

export interface SchoolTransferReaders {
  readFile(tenantId: string, attemptId: string, file: BlobDescriptor): Promise<Uint8Array>;
  /** Must serialize a self-contained native project with every verified dependency.
   * Return null if this module or revision cannot be fully exported. */
  exportProject(
    tenantId: string,
    seatId: string,
    projectId: string,
    revision: number,
    moduleKey: string,
    versionId: string | null,
  ): Promise<Uint8Array | null>;
}

function bytes(value: unknown) {
  return Buffer.from(JSON.stringify(value), 'utf8');
}
function digest(value: Uint8Array) {
  return createHash('sha256').update(value).digest('hex');
}

async function materialize(
  row: ArchiveSource,
  readers: SchoolTransferReaders,
): Promise<Uint8Array> {
  switch (row.kind) {
    case 'file': {
      const file = row.file;
      const body = await readers.readFile(row.tenantId, row.attemptId, file);
      if (body.byteLength !== file.sizeBytes || digest(body) !== file.sha256)
        throw new Error('Submitted file unavailable or corrupt');
      return bytes({
        name: file.name,
        contentType: file.contentType,
        sha256: file.sha256,
        base64: Buffer.from(body).toString('base64'),
      });
    }
    case 'essay': {
      const body = Buffer.from(row.text, 'utf8');
      if (digest(body) !== row.sha256) throw new Error('Essay digest mismatch');
      return body;
    }
    case 'grade':
      if (
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1 ||
        (row.value !== null && (!Number.isInteger(row.value) || row.value < 0 || row.value > 100))
      )
        throw new Error('Invalid grade revision');
      return bytes({
        title: row.title,
        recordedAt: row.recordedAt,
        revision: row.revision,
        value: row.value,
      });
    case 'result':
      if (
        row.percentageBasisPoints !== null &&
        (!Number.isInteger(row.percentageBasisPoints) ||
          row.percentageBasisPoints < 0 ||
          row.percentageBasisPoints > 10000)
      )
        throw new Error('Invalid assessment result');
      return bytes({
        title: row.title,
        recordedAt: row.recordedAt,
        percentageBasisPoints: row.percentageBasisPoints,
      });
    case 'project': {
      const body = await readers.exportProject(
        row.tenantId,
        row.seatId,
        row.projectId,
        row.revision,
        row.moduleKey,
        row.versionId,
      );
      if (!body?.byteLength) throw new Error('Complete project revision unavailable');
      return bytes({
        title: row.title,
        moduleKey: row.moduleKey,
        revision: row.revision,
        base64: Buffer.from(body).toString('base64'),
      });
    }
    default:
      throw new Error('Unsupported transfer record');
  }
}

/** Inventory and rows must be read from the same authorized, consistent database snapshot. */
export async function materializeSchoolTransfer(
  scope: TransferArchiveScope,
  inventory: ReadonlyArray<{ kind: TransferRecordKind; id: string }>,
  rows: AsyncIterable<ArchiveSource> | Iterable<ArchiveSource>,
  readers: SchoolTransferReaders,
  stage: (sha256: string, bytes: Uint8Array) => Promise<void>,
) {
  const expected = new Set(inventory.map((r) => r.kind + '/' + r.id));
  if (expected.size !== inventory.length) throw new Error('Duplicate archive inventory');
  const records = [];
  for await (const row of rows) {
    if (
      row.tenantId !== scope.sourceTenantId ||
      row.classroomId !== scope.sourceClassroomId ||
      row.seatId !== scope.sourceSeatId ||
      !expected.delete(row.kind + '/' + row.id)
    )
      throw new Error('Unexpected archive source');
    const payload = await materialize(row, readers);
    const sha256 = digest(payload);
    await stage(sha256, payload);
    records.push({
      kind: row.kind,
      sourceRecordId: row.id,
      byteLength: payload.byteLength,
      sha256,
    });
  }
  if (expected.size) throw new Error('Incomplete school transfer archive');
  return sealSchoolTransferManifest(scope, records);
}
