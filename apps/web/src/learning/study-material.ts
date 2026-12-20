import { call, type ApiResult } from '../api-call';

export interface StudyMaterialInput {
  title: string;
  instructions?: string;
  materialVersionId?: string;
  classroomId: string;
  learnerIds?: string[];
  dueAt?: string;
  requestKey: string;
}

/** A single receipt covers creation, publication and delivery, including network retries. */
export function publishStudyMaterial({
  classroomId,
  ...material
}: StudyMaterialInput): Promise<ApiResult<{ courseId: string; runId: string }>> {
  return call(`/api/classrooms/${encodeURIComponent(classroomId)}/study-material`, {
    method: 'POST',
    body: JSON.stringify({
      ...material,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  });
}
