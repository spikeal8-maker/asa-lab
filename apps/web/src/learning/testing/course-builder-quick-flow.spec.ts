// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  api,
  type AuthoredActivityLearnerPreview,
  type Course,
  type CourseLesson,
  type LibraryAssignment,
} from '../../api';
import { CoursesPanel } from '../../components/CoursesPanel';
import { installCourseEditorTestDom } from '../../components/course-editor-test-dom';
import { CanonicalPracticePicker } from '../../components/CanonicalPracticePicker';

let root: Root;
let host: HTMLDivElement;
let restore: () => void;
const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const initial = environment.IS_REACT_ACT_ENVIRONMENT;

beforeAll(() => {
  restore = installCourseEditorTestDom();
  environment.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
afterAll(() => {
  restore();
  if (initial === undefined) delete environment.IS_REACT_ACT_ENVIRONMENT;
  else environment.IS_REACT_ACT_ENVIRONMENT = initial;
});

function button(text: string, scope: Element = host): HTMLButtonElement {
  const button = [...scope.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!button) throw new Error('Нет кнопки ' + text);
  return button;
}

async function click(text: string, scope: Element = host) {
  const target = button(text, scope);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

async function change(selector: string, text: string) {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    selector,
  )!;
  expect(input).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text);
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}

async function render(element: ReactElement) {
  await act(async () => root.render(element));
}

function setup(wrongVersion = false) {
  let revision = 0;
  let lesson: CourseLesson | null = null;
  const title = 'Автоматический ночник';
  const course: Course = {
    id: 'course',
    title,
    summary: null,
    visibility: 'private',
    ageBand: null,
    itemCount: 0,
    sectionCount: 1,
    lessonCount: 0,
    assignmentCount: 0,
    sharedWith: 0,
    copiedFromCourseId: null,
    publicationState: 'draft',
    publishedVersion: null,
    publishedAt: null,
    draftRevision: 1,
    createdAt: '',
    updatedAt: '',
    archivedAt: null,
  };
  vi.spyOn(api, 'listCourses').mockImplementation(async () => ({
    ok: true,
    status: 200,
    data: {
      items: revision
        ? [{ ...course, lessonCount: Number(!!lesson), draftRevision: revision }]
        : [],
    },
  }));
  vi.spyOn(api, 'saveCourse').mockImplementation(async () => ({
    ok: true,
    status: 201,
    data: { id: 'course', draftRevision: ++revision },
  }));
  vi.spyOn(api, 'courseOutline').mockImplementation(async () => ({
    ok: true,
    status: 200,
    data: {
      draftRevision: revision,
      sections: [
        {
          id: 'section',
          title: 'Первый раздел',
          summary: null,
          hidden: false,
          position: 0,
          lessons: lesson ? [lesson] : [],
        },
      ],
    },
  }));
  const save = vi
    .spyOn(api, 'saveCourseLesson')
    .mockImplementation(async (_course, _lesson, input) => {
      lesson = {
        ...input,
        id: 'lesson',
        position: 0,
        hidden: false,
        assignmentTitle: null,
        moduleKey: null,
        learningActivityVersionId: null,
      };
      return { ok: true, status: 201, data: { id: 'lesson', draftRevision: ++revision } };
    });
  const publish = vi.spyOn(api, 'publishCourse').mockImplementation(async () => {
    revision++;
    return {
      ok: true,
      status: 201,
      data: { versionId: 'published-id', versionNumber: 4, publishedAt: '', reused: false },
    };
  });
  vi.spyOn(api, 'authorVersions').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [
        {
          id: wrongVersion ? 'other-id' : 'published-id',
          versionNumber: 4,
          outline: {
            course: { title, summary: null },
            sections: [
              {
                sourceSectionId: 'section',
                title: 'Первый раздел',
                summary: null,
                lessons: [
                  {
                    sourceLessonId: 'lesson',
                    title: 'Свет',
                    content: null,
                    blocks: [{ id: 'intro', type: 'paragraph', text: 'Измерьте напряжение.' }],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  });
  vi.spyOn(api, 'listClassrooms').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [{ id: 'class', title: '7Б', archivedAt: null } as never],
      meta: { total: 1 },
    },
  });
  const assign = vi.spyOn(api, 'assignCourseToClassroom').mockResolvedValue({
    ok: true,
    status: 201,
    data: { runId: 'run', versionNumber: 4, reused: false },
  });
  return { save, publish, assign, title };
}

async function fillNewLesson(title: string) {
  await render(
    createElement(CoursesPanel, {
      assignments: [],
      canTeach: true,
      onChanged: vi.fn(),
      startCreating: true,
    }),
  );
  await change('.course-form-dialog input', title);
  await click('Создать курс', host.querySelector('.course-form-dialog')!);
  await change('[aria-label="Название урока"]', 'Свет');
  await change('[aria-label="Текст блока"]', 'Измерьте напряжение.');
}

it('opens the first lesson and confirms class, audience and current version in one submission', async () => {
  const { save, publish, assign, title } = setup();
  await fillNewLesson(title);
  expect(save).not.toHaveBeenCalled();
  await click('Выдать курс');
  expect(save).toHaveBeenCalledWith(
    'course',
    null,
    expect.objectContaining({ title: 'Свет', sectionId: 'section', expectedRevision: 1 }),
  );
  expect(host.querySelector('.course-delivery-snapshot')?.textContent).toContain('Свет');
  await change('[aria-label="Класс для курса"]', 'class');
  expect(host.querySelector('.course-delivery-summary')?.textContent).toContain('7Б');
  expect(publish).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  await click('Опубликовать и назначить');
  expect(publish).toHaveBeenCalledWith('course', 2, 'course-publish:course:2');
  expect(assign).toHaveBeenCalledWith(
    'class',
    'course',
    null,
    expect.objectContaining({ versionNumber: 4, audienceType: 'whole_class' }),
  );
  expect(host.textContent).toContain('Сервер подтвердил версию 4');
});

it('refuses to deliver a different version with the same version number', async () => {
  const { assign, title } = setup(true);
  await fillNewLesson(title);
  await click('Выдать курс');
  await change('[aria-label="Класс для курса"]', 'class');
  await click('Опубликовать и назначить');
  expect(assign).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Точная опубликованная версия недоступна');
});

it('previews an edited lesson without publishing or assigning it', async () => {
  const { assign, publish, title } = setup();
  await fillNewLesson(title);
  await click('Как ученик');
  await click('Сохранить и перейти');
  expect(host.querySelector('.course-rehearsal')?.textContent).toContain('Измерьте напряжение.');
  await click('Материал прочитан');
  expect(host.textContent).toContain('Все уроки пройдены в примере');
  expect(publish).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

function preview(id: string, kind = 'essay'): AuthoredActivityLearnerPreview {
  return {
    kind,
    source: {
      kind: 'published',
      id,
      versionNumber: 1,
      draftRevision: null,
      contentDigest: 'digest',
    },
    assignment: {
      title: 'Свет',
      goal: null,
      brief: 'Измерьте напряжение.',
      blocks: [],
      sampleImage: null,
    },
    moduleKey: kind === 'project' ? 'electronics' : null,
    resultMode: 'completion',
    maxPoints: null,
    policies: {},
    learnerRuntime: false,
  };
}
it('inserts the full ordered selection only after checking every pin', async () => {
  vi.spyOn(api, 'authoredActivities').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: ['A', 'B'].map((title) => ({
        title,
        id: title,
        kind: 'essay',
        draftRevision: 1,
        currentPublishedVersionId: 'version-' + title,
      })),
    },
  });
  let broken = true;
  vi.spyOn(api, 'previewAuthoredActivityVersion').mockImplementation(async (id, version) => ({
    ok: true,
    status: 200,
    data: preview(broken && id === 'A' ? 'wrong' : version),
  }));
  const many = vi.fn();
  await render(
    createElement(CanonicalPracticePicker, {
      autoOpen: 'select',
      selectionLimit: 2,
      allowResponses: true,
      onSelectMany: many,
      value: '',
      onChange: vi.fn(),
    }),
  );
  const boxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => boxes[1]!.click());
  await act(async () => boxes[0]!.click());
  await click('Добавить выбранные (2)');
  expect(many).not.toHaveBeenCalled();
  broken = false;
  await click('Добавить выбранные (2)');
  expect(many).toHaveBeenCalledWith(['version-B', 'version-A']);
});

it.each([true, false])(
  'imports a linked project without editing the original, module available = %s',
  async (available) => {
    const source = {
      id: 'legacy',
      title: 'Свет',
      brief: 'Измерьте напряжение.',
      goal: null,
      moduleKey: 'electronics',
      archivedAt: null,
    } as LibraryAssignment;
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            moduleKey: 'electronics',
            creatable: true,
            learningCapabilities: { assignable: available },
          } as never,
        ],
      },
    });
    const create = vi
      .spyOn(api, 'createActivityDraft')
      .mockResolvedValue({ ok: true, status: 201, data: { id: 'linked', draftRevision: 1 } });
    vi.spyOn(api, 'authoredActivity').mockImplementation(async () => ({
      ok: true,
      status: 200,
      data: {
        id: 'linked',
        title: 'Свет',
        kind: 'project',
        draftRevision: 1,
        draftSampleImage: null,
        currentPublishedVersionId: null,
        draft: create.mock.calls[0]![0],
        inheritedGoal: null,
      },
    }));
    const original = vi.spyOn(api, 'saveLibraryAssignment');
    const publish = vi.spyOn(api, 'publishAuthoredActivity').mockResolvedValue({
      ok: true,
      status: 201,
      data: { id: 'published', versionNumber: 1, contentDigest: 'digest', reused: false },
    });
    vi.spyOn(api, 'previewAuthoredActivityVersion').mockResolvedValue({
      ok: true,
      status: 200,
      data: preview('published', 'project'),
    });
    const add = vi.fn();
    await render(
      createElement(CanonicalPracticePicker, {
        autoOpen: 'select',
        legacyAssignments: [source],
        value: '',
        onChange: add,
      }),
    );
    await click('Добавить копию');
    expect(original).not.toHaveBeenCalled();
    if (available) {
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ sourceTeacherAssignmentId: 'legacy', kind: 'project' }),
        'course:source:legacy',
      );
      expect(publish).toHaveBeenCalledWith('linked', 1, 'publish:linked:1');
      expect(add).toHaveBeenCalledWith('published', 'Свет');
    } else {
      expect(create).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    }
  },
);
