import { randomUUID } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function checkedId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('learning-invalid-id');
  return value;
}

// Teacher setup on a disposable test class, after the whole roster exists.
export async function prepareCourse(request, classroomId) {
  const path = `/api/classrooms/${checkedId(classroomId)}/study-material`;
  const result = await request('setup.issue-material', path, {
    method: 'POST',
    body: {
      title: 'C3000 · Датчик освещённости',
      instructions:
        'Датчик показал 240, 260 и 250 люкс. Вычислите среднее значение и отметьте материал прочитанным.',
      requestKey: randomUUID(),
      timeZone: 'Europe/Moscow',
    },
  });
  return { courseRunId: checkedId(result?.runId) };
}

function findMaterial(data, courseRunId, lessonId) {
  if (!Array.isArray(data?.items)) throw new Error('learning-invalid-list');
  const courses = data.items.filter((item) => item?.id === courseRunId);
  const course = courses[0];
  if (courses.length !== 1 || course.status !== 'open' || !Array.isArray(course.sections)) {
    throw new Error('learning-open-course-required');
  }
  const lessons = course.sections
    .flatMap((section) => section?.lessons)
    .filter(
      (item) => item?.kind === 'material' && (lessonId === undefined || item.id === lessonId),
    );
  if (lessons.length !== 1) throw new Error('learning-exact-material-required');
  return { id: checkedId(lessons[0].id), completedAt: lessons[0].completedAt };
}

// Follow e2e/learning-quick-issue.spec.ts from the learner's Courses tab.
export async function learning({ fixture, request }) {
  if (!['seat', 'account'].includes(fixture?.kind)) throw new Error('learning-invalid-kind');
  const scope = fixture.kind === 'seat' ? 'me' : 'account';
  const base = `/api/class-join/${scope}/course-runs`;
  const courseRunId = checkedId(fixture.courseRunId);
  const list = async (lessonId) =>
    findMaterial(await request('read.course-list', base), courseRunId, lessonId);
  const lesson = await list(fixture.lessonId);
  if (lesson.completedAt !== null) throw new Error('learning-fresh-material-required');
  const lessonUrl = `${base}/${courseRunId}/lessons/${lesson.id}`;
  const session = randomUUID();
  const start = performance.now();

  async function study(seq) {
    const seconds = seq === 0 ? 0 : Math.floor((performance.now() - start) / 1000);
    const receipt = await request('write.course-study', `${lessonUrl}/study`, {
      method: 'POST',
      body: { session, seq, seconds, videos: [] },
    });
    if (receipt?.writable !== true) throw new Error('learning-study-not-writable');
  }

  await study(0);
  const help = await request('read.course-help', `${lessonUrl}/help`);
  if (help?.status !== 'none' || !Number.isSafeInteger(help.revision)) {
    throw new Error('learning-help-state');
  }
  return {
    tick: (round) => study(round + 1),
    async finish() {
      const receipt = await request('write.course-progress', `${lessonUrl}/progress`, {
        method: 'POST',
        body: { completed: true },
      });
      const stamp = receipt?.completedAt;
      if (typeof stamp !== 'string' || !Number.isFinite(Date.parse(stamp))) {
        throw new Error('learning-progress-unconfirmed');
      }
      const saved = await list(lesson.id);
      if (saved.completedAt !== stamp) throw new Error('learning-progress-mismatch');
    },
  };
}
