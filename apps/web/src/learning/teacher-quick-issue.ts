import { api, type AuthoredActivityDraft } from '../api';
import { newClientId } from '../client-id';
import { publishForAssignment } from './prepare-assignment';

export type QuickResponse = 'essay' | 'study' | 'file';
export type AdvancedResponse = 'project' | 'quiz';

export interface QuickTask {
  readonly kind: QuickResponse;
  readonly title: string;
  readonly instructions: string;
  readonly maxPoints: string;
}

export const blankTask: QuickTask = {
  kind: 'essay',
  title: '',
  instructions: '',
  maxPoints: '',
};

export const responseNames = {
  essay: 'Письменный ответ',
  study: 'Только изучить',
  file: 'Файл',
  quiz: 'Тест',
  project: 'Проект',
};

export function validTask(task: QuickTask): boolean {
  const value = Number(task.maxPoints);
  return (
    !!task.title.trim() &&
    !!task.instructions.trim() &&
    (task.kind !== 'study' || (task.title.length <= 160 && task.instructions.length <= 6000)) &&
    (task.kind === 'study' ||
      !task.maxPoints ||
      (Number.isInteger(value) && value > 0 && value <= 100000))
  );
}

export const activityDefaults: AuthoredActivityDraft = {
  title: '',
  goal: null,
  instructions: '',
  moduleKey: null,
  resultMode: 'completion',
  maxPoints: null,
  policies: {
    attemptPolicy: { maxAttempts: 1 },
    resultSelectionPolicy: { mode: 'latest_accepted' },
    completionPolicy: { mode: 'accepted' },
    latePolicy: { mode: 'allow_until_close' },
    assessmentPolicy: { mode: 'manual' },
    feedbackReleasePolicy: { mode: 'immediate' },
  },
};

export function taskDraft(
  task: QuickTask,
  kind: AdvancedResponse | 'essay' | 'file',
): AuthoredActivityDraft {
  const points = kind === 'quiz' ? null : Number(task.maxPoints) || null;
  return {
    ...activityDefaults,
    kind,
    title: task.title.trim(),
    instructions: task.instructions.trim(),
    resultMode: points ? 'graded' : 'completion',
    maxPoints: points,
  };
}

/** A lost create or publish response must not create another copy in the author's library. */
export function createQuickPublication() {
  let previous: { payload: string; id: string } | undefined;
  return async (task: QuickTask, isActive: () => boolean, onCreated?: (id: string) => void) => {
    if (task.kind === 'study' || !validTask(task)) return null;
    const draft = taskDraft(task, task.kind);
    const payload = JSON.stringify(draft);
    if (payload !== previous?.payload) previous = { payload, id: newClientId() };
    const created = await api.createActivityDraft(draft, previous.id);
    if (!isActive()) return null;
    if (!created.ok) return created;
    onCreated?.(created.data.id);
    return publishForAssignment({
      id: created.data.id,
      revision: created.data.draftRevision,
      title: draft.title,
      instructions: draft.instructions,
    });
  };
}

export const taskTemplates = [
  {
    label: 'Python',
    kind: 'essay',
    title: 'Python · длина серии',
    instructions:
      'Прочитайте строку чисел через пробел и найдите самую длинную серию одинаковых чисел подряд. Если строка пустая, выведите 0. Для «1 2 2 2 4» результат 3. Пришлите код, результаты трёх запусков и пояснение в комментариях, как учтён последний элемент.\n\nИнструмент ASA Lab · Python',
  },
  {
    label: 'C++',
    kind: 'essay',
    title: 'C++ · ближайшая температура',
    instructions:
      'Даны размер массива и целые температуры от −100 до 100. Найдите ближайшую к нулю температуру. При равенстве модулей выбирайте положительную. Для «4 -2 5 2 -8» выведите 2. Пришлите код на C++, результаты трёх тестов и объяснение выбора в комментариях.\n\nИнструмент ASA Lab · C++',
  },
  {
    label: 'Робототехника',
    kind: 'essay',
    title: 'Робот · остановка перед препятствием',
    instructions:
      'В симуляторе задайте движение робота и остановку за 15 см от препятствия. Проверьте два значения скорости. Приложите сохранённую версию проекта. Опишите алгоритм, результаты и различия в тормозном пути.\n\nИнструмент ASA Lab · Робототехника',
  },
  {
    label: 'ИИ и HTML',
    kind: 'essay',
    title: 'Сайт о городе · от плана до правок',
    instructions:
      'Составьте с ИИ план одностраничного сайта о своём городе. Проверьте факты, выберите два изображения с разрешением на использование, добавьте источники и описания. Оцените первую версию и внесите две правки. Вставьте в ответ две версии HTML от <html> до </html> со ссылками на изображения. Объясните, что изменили для телефона и как проверили результат. Приложите только выбранные фрагменты диалога без личных данных. Если ИИ недоступен, подготовьте план самостоятельно и попросите отзыв у коллеги.\n\nИнструмент ASA Lab · ИИ-чат',
  },
  {
    label: 'Шахматы',
    kind: 'essay',
    title: 'Шахматы · разбор трёх партий',
    instructions:
      'После выдачи задания завершите три сетевые партии в ASA Lab. Для каждой приведите запись ходов или ссылку на результат. Выберите по одному важному моменту, укажите номер хода, объясните свой выбор и предложите альтернативу. Преподаватель проверит приложенные записи и разбор.\n\nИнструмент ASA Lab · Шахматы',
  },
  {
    label: 'Шашки',
    kind: 'essay',
    title: 'Шашки · три партии и разбор комбинаций',
    instructions:
      'После выдачи задания завершите три сетевые партии в ASA Lab. Приложите записи партий и разберите по одной комбинации из каждой игры. Укажите, какие взятия изменили позицию и как можно было сыграть иначе.\n\nИнструмент ASA Lab · Шашки',
  },
  {
    label: 'Scratch',
    kind: 'file',
    title: 'Scratch · интерактивная викторина',
    instructions:
      'Сделайте викторину из трёх вопросов с переменной для счёта. При повторном запуске обнуляйте счёт. Проверьте два разных набора ответов, сохраните проект и сдайте файл .sb3.',
  },
] as const;
