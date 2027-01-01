import type { CatalogueCoursePreview } from '../api';
import { call } from '../api-call';

export type ReadingLesson = CatalogueCoursePreview['sections'][number]['lessons'][number];

export interface ReadingPosition {
  lastLessonId: string | null;
  readLessonIds: string[];
}

export interface ReadingPreview extends CatalogueCoursePreview {
  cover?: string | null;
  authorName?: string;
  ageBand?: string | null;
  study?: ReadingPosition & {
    enrolled: boolean;
    canEnroll: boolean;
    isAuthor?: boolean;
    enrollmentOpen?: boolean;
    readableIds: string[];
    latestId: string;
    latestNumber: number;
  };
}

export interface ReadingSummary {
  courseId: string;
  title: string;
  versionNumber: number;
  readCount: number;
  materialCount: number;
  lastTitle: string | null;
  updatedAt: string;
}

const shelf = '/api/gallery/self-study';
export const selfStudy = {
  list: () => call<{ items: ReadingSummary[] }>(shelf),
  start: (courseId: string, versionId: string, switchFrom?: string) =>
    call<ReadingPosition>(shelf + '/' + encodeURIComponent(courseId), {
      method: 'POST',
      body: JSON.stringify({ versionId, switchFrom }),
    }),
  bookmark: (courseId: string, versionId: string, lessonId: string, read: boolean) =>
    call<ReadingPosition>(
      shelf + '/' + encodeURIComponent(courseId) + '/lessons/' + encodeURIComponent(lessonId),
      {
        method: 'PUT',
        body: JSON.stringify({ versionId, read }),
      },
    ),
};

export function containsPractice(lesson: ReadingLesson): boolean {
  return (
    lesson.kind === 'assignment' ||
    !!lesson.learningActivityVersionId ||
    lesson.blocks.some((block) => block.type === 'activity' && block.hidden !== true)
  );
}
