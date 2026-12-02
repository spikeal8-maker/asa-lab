import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSchoolTransferManifest,
  readSchoolTransferManifest,
  checkTransferPayload,
} from '../application/school-transfer-archive.ts';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const scope = {
  requestId: id(1),
  sourceTenantId: id(2),
  sourceClassroomId: id(3),
  sourceSeatId: id(4),
  destinationTenantId: id(5),
  destinationClassroomId: id(6),
};
const entry = {
  tenantId: id(2),
  classroomId: id(3),
  seatId: id(4),
  kind: 'essay' as const,
  id: id(7),
  payload: Buffer.from('Мой ответ'),
};
test('archive is deterministic and bound to the exact approved student and destination', () => {
  const file = { ...entry, kind: 'file' as const, id: id(8) };
  const a = createSchoolTransferManifest(scope, [file, entry]);
  assert.deepEqual(a, createSchoolTransferManifest(scope, [entry, file]));
  const [record] = readSchoolTransferManifest(a.json, a.sha256, scope);
  checkTransferPayload(record, entry.payload);
  assert.throws(() => checkTransferPayload(record, Buffer.from('другая версия')));
  assert.throws(() =>
    readSchoolTransferManifest(a.json, a.sha256, { ...scope, destinationClassroomId: id(9) }),
  );
  assert.throws(() => readSchoolTransferManifest(a.json + ' ', a.sha256, scope));
  assert.throws(() => createSchoolTransferManifest(scope, [entry, entry]));
  for (const key of ['tenantId', 'classroomId', 'seatId'])
    assert.throws(() => createSchoolTransferManifest(scope, [{ ...entry, [key]: id(9) }]));
});
