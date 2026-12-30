import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { expect, it, vi } from 'vitest';
import { ClassroomsController } from './classrooms.controller';

function fixture(teacher = true, allowed = true) {
  const id = randomUUID(),
    accountId = randomUUID();
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('classroom_manage_protection')) return { rows: [{ saved: allowed }] };
    if (sql.includes('classroom_management_summary'))
      return {
        rows: [
          {
            id,
            title: 'Класс',
            safe_mode_default: false,
            join_code_version: null,
            student_count: 0,
            created_at: '2026-03-01T00:00:00Z',
          },
        ],
      };
    throw new Error('Unexpected query');
  });
  const controller = new ClassroomsController(
    ...([
      { resolve: async () => ({ accountId }) },
      {
        capabilities: async () => (teacher ? [{ capability: 'educator', state: 'verified' }] : []),
      },
      {},
      {},
      {},
      { query },
    ] as unknown as ConstructorParameters<typeof ClassroomsController>),
  );
  const change = (body: unknown) =>
    controller.updatePolicy({ cookies: {} } as FastifyRequest, id, body);
  return { change, query, accountId, id };
}
it('never silently removes individual protection when the teacher turns off the class default', async () => {
  const { change, query, accountId, id } = fixture();
  await change({ safeModeDefault: false });
  expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('classroom_manage_protection'), [
    accountId,
    id,
    false,
    false,
  ]);
  await change({ safeModeDefault: false, resetStudentProtection: true });
  expect(query).toHaveBeenNthCalledWith(3, expect.stringContaining('classroom_manage_protection'), [
    accountId,
    id,
    false,
    true,
  ]);
});
it('rejects ambiguous resets before writing any protection settings', async () => {
  const { change, query } = fixture();
  for (const input of [
    { safeModeDefault: true, resetStudentProtection: true },
    { safeModeDefault: false, resetStudentProtection: 'false' },
    { resetStudentProtection: true },
    { safeModeDefault: null },
    { safeModeDefault: false, accountId: randomUUID() },
  ]) {
    await expect(change(input)).rejects.toMatchObject({ status: 400 });
  }
  expect(query).not.toHaveBeenCalled();
});
it('requires both the teacher capability and write access to this active classroom', async () => {
  const pupil = fixture(false);
  await expect(pupil.change({ safeModeDefault: false })).rejects.toMatchObject({ status: 403 });
  expect(pupil.query).not.toHaveBeenCalled();
  const unrelated = fixture(true, false);
  await expect(
    unrelated.change({ safeModeDefault: false, resetStudentProtection: true }),
  ).rejects.toMatchObject({ status: 404 });
  expect(unrelated.query).toHaveBeenCalledTimes(1);
});
