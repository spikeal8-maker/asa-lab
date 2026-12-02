import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { materializeSchoolTransfer } from '../application/materialize-school-transfer';
import { readSchoolTransferManifest } from '../application/school-transfer-archive';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const scope = {
  requestId: id(1),
  sourceTenantId: id(2),
  sourceClassroomId: id(3),
  sourceSeatId: id(4),
  destinationTenantId: id(5),
  destinationClassroomId: id(6),
};
const origin = { tenantId: id(2), classroomId: id(3), seatId: id(4) };
const text = 'Файл ученика';
const blob = Buffer.from(text);
const sha256 = createHash('sha256').update(blob).digest('hex');
const rows = [
  {
    ...origin,
    kind: 'file' as const,
    id: id(7),
    attemptId: id(8),
    file: {
      id: id(9),
      name: 'quiz.txt',
      contentType: 'text/plain',
      sizeBytes: blob.length,
      sha256,
    },
  },
  { ...origin, kind: 'essay' as const, id: id(10), text, sha256 },
  {
    ...origin,
    kind: 'grade' as const,
    id: id(11),
    revision: 1,
    value: 0,
    title: 'Работа',
    recordedAt: '2026-01-03T00:00:00Z',
  },
  {
    ...origin,
    kind: 'project' as const,
    projectId: id(12),
    versionId: null,
    id: id(12),
    revision: 2,
    moduleKey: 'robotics',
    title: 'Проект',
  },
];
it('stages complete immutable content and refuses missing or unverifiable data', async () => {
  const staged = new Map<string, Uint8Array>();
  const readers = { readFile: async () => blob, exportProject: async () => blob };
  const stage = async (d: string, b: Uint8Array) => {
    staged.set(d, b);
  };
  const archive = await materializeSchoolTransfer(scope, rows, rows, readers, stage);
  const records = readSchoolTransferManifest(archive.json, archive.sha256, scope);
  expect(records).toHaveLength(4);
  const file = records.find((r) => r.kind === 'file')!;
  expect(JSON.parse(Buffer.from(staged.get(file.sha256)!).toString()).base64).toBe(
    blob.toString('base64'),
  );
  await expect(
    materializeSchoolTransfer(scope, rows, rows.slice(1), readers, stage),
  ).rejects.toThrow('Incomplete');
  await expect(
    materializeSchoolTransfer(
      scope,
      rows,
      rows,
      { ...readers, readFile: async () => Buffer.from('x') },
      stage,
    ),
  ).rejects.toThrow('corrupt');
  await expect(
    materializeSchoolTransfer(
      scope,
      rows,
      rows,
      { ...readers, exportProject: async () => null },
      stage,
    ),
  ).rejects.toThrow('revision unavailable');
});
