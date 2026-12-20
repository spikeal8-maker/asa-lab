import { call } from '../api-call';

const root = '/api/learning/robotics';
const runs = (run: string, attempt: string) =>
  root + '/runs/' + encodeURIComponent(run) + '/attempts/' + encodeURIComponent(attempt);
export interface RobotChoice {
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
}
export interface RobotSnapshot {
  snapshotId: string;
  title: string;
  revision: number;
}
export interface RobotReview {
  title: string;
  revision: number;
  createdAt: string;
  artifact: unknown;
}
export const roboticsEvidence = {
  list: (run: string, attempt: string) =>
    call<{ items: RobotChoice[]; snapshots?: RobotSnapshot[] }>(runs(run, attempt) + '/projects'),
  attach: (run: string, attempt: string, choice: RobotChoice) =>
    call<RobotSnapshot>(runs(run, attempt) + '/snapshot', {
      method: 'POST',
      body: JSON.stringify({ projectId: choice.id, revision: choice.revision }),
    }),
  review: (classroom: string, attempt: string, id: string) =>
    call<RobotReview>(
      root +
        '/classes/' +
        encodeURIComponent(classroom) +
        '/attempts/' +
        encodeURIComponent(attempt) +
        '/snapshots/' +
        encodeURIComponent(id),
    ),
};
const marker =
  /\[Робот ASA Lab · ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/g;
export function robotSnapshotId(text: string): string | null {
  const found = [...text.matchAll(marker)];
  return found.length === 1 ? (found[0]?.[1] ?? null) : null;
}
export function withRobotSnapshot(text: string, id: string | null): string {
  const clean = text.replace(marker, '').trimEnd();
  return id ? clean + (clean ? '\n\n' : '') + '[Робот ASA Lab · ' + id + ']' : clean;
}
