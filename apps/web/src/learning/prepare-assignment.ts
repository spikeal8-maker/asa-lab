import { api } from '../api';

/** A saved draft is safe to show in a recipient picker. Only confirmation publishes it. */
export interface AssignmentDraft {
  readonly id: string;
  readonly revision: number;
  readonly materialOnly?: boolean;
  readonly title: string;
  readonly instructions: string | null;
}

export function publishForAssignment(draft: AssignmentDraft) {
  // The publish endpoint reuses the immutable version for the exact revision.
  // A root's currentPublishedVersionId may still refer to a previous draft.
  return api.publishAuthoredActivity(
    draft.id,
    draft.revision,
    `publish:${draft.id}:${draft.revision}`,
  );
}
