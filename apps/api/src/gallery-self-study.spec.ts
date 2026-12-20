import type { ActiveContextUseCase, AccountDirectoryPort } from '@asa-lab/identity';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { GalleryController } from './gallery.controller.js';

const principal = '11111111-1111-4111-8111-111111111111';
const course = '22222222-2222-4222-8222-222222222222';
const versionId = '33333333-3333-4333-8333-333333333333';
const lesson = '44444444-4444-4444-8444-444444444444';
const pin = '55555555-5555-4555-8555-555555555555';
const hash = 'a'.repeat(64);
const request = { cookies: { asa_session: 'session' } } as unknown as FastifyRequest;
const account = '66666666-6666-4666-8666-666666666666';
function setup(rows: unknown[] = [], seat = false) {
  const query = vi.fn(async () => ({ rows }));
  if (seat) {
    query
      .mockResolvedValueOnce({ rows: [{ seat_id: lesson }] })
      .mockResolvedValueOnce({ rows: [{ id: principal }] });
  }
  const controller = new GalleryController(
    {
      resolve: async () => (seat ? null : { principalId: principal, accountId: account }),
    } as unknown as ActiveContextUseCase,
    {} as AccountDirectoryPort,
    { query } as unknown as pg.Pool,
  );
  return { query, controller };
}
describe('public reading access', () => {
  it('uses only the active account, validates the command and never accepts assessment fields', async () => {
    const { query, controller } = setup([{ last_lesson_id: lesson, read_lesson_ids: [lesson] }]);
    await expect(
      controller.startStudy(request, course, { versionId, accountId: account }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.readLesson(request, course, lesson, { versionId, read: true, grade: 5 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.readLesson(request, course, lesson, { versionId, read: 'true' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
    await expect(
      controller.readLesson(request, course, lesson, { versionId, read: true }),
    ).resolves.toEqual({ lastLessonId: lesson, readLessonIds: [lesson] });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('knowledge_save'), [
      principal,
      account,
      course,
      versionId,
      lesson,
      true,
      null,
    ]);
  });
  it('rejects a stale or unavailable edition without faking an acknowledgement', async () => {
    const { controller } = setup();
    await expect(controller.startStudy(request, course, { versionId })).rejects.toMatchObject({
      status: 409,
    });
  });
  it('does not create a personal record for a classroom seat', async () => {
    const { query, controller } = setup([], true);
    const seatRequest = {
      cookies: { asa_student_session: 'only-seat' },
    } as unknown as FastifyRequest;
    await expect(controller.startStudy(seatRequest, course, { versionId })).rejects.toMatchObject({
      status: 403,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('returns the learner-safe pin with a visible-edition media URL', async () => {
    const { controller } = setup([
      {
        version_id: versionId,
        version_number: 1,
        published_at: '2026-01-01',
        title: 'Материал',
        outline: {
          sections: [
            {
              lessons: [
                {
                  sourceLessonId: lesson,
                  blocks: [{ id: 'm', type: 'manual-material', learningActivityVersionId: pin }],
                },
              ],
            },
          ],
        },
        pins: [
          {
            version_id: pin,
            version_number: 2,
            title: 'Введение',
            answerKey: 'secret',
            blocks: [
              {
                type: 'file',
                name: 'intro.pdf',
                contentHash: hash,
                src: '/secret',
                feedback: 'secret',
              },
            ],
          },
        ],
      },
    ]);
    const result = await controller.knowledgeCourse(request, course);
    expect(result.pinnedItems?.[pin]?.blocks[0]).toMatchObject({
      src:
        '/api/gallery/knowledge/' +
        course +
        '/versions/' +
        versionId +
        '/pins/' +
        pin +
        '/file/' +
        hash,
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('never returns unsupported content types or bytes from another hash', async () => {
    for (const data of [
      { content_type: 'text/html', content_hash: hash },
      { content_type: 'application/pdf', content_hash: 'b'.repeat(64) },
    ]) {
      const { controller } = setup([data]);
      await expect(
        controller.knowledgeMedia(
          request,
          {} as FastifyReply,
          course,
          versionId,
          pin,
          'file',
          hash,
        ),
      ).rejects.toMatchObject({ status: 404 });
    }
  });
});
