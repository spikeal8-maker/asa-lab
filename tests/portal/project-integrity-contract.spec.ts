import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const source = (path: string): string => readFileSync(resolve(root, path), 'utf8');

describe('project integrity contract', () => {
  it('requires an exact base revision and an idempotent mutation id', () => {
    const controller = source('apps/api/src/projects.controller.ts');
    const repository = source('contexts/projects/infrastructure/pg-project.repository.ts');
    expect(controller).toContain("['document', 'baseRevision', 'mutationId']");
    expect(repository).toContain('d.revision=$8');
    expect(repository).toContain('last_mutation_id=$9::uuid');
    expect(repository).toContain('d.document_json=$5::jsonb');
  });

  it('keeps a local journal and flush trigger in every project editor', () => {
    const electronics = 'apps/web/src/electronics/use-workbench-project-state.ts';
    const minuteSave = 'apps/web/src/modules/use-minute-draft-save.ts';
    const editors = [
      'apps/web/src/chess/use-chess-project.ts',
      'apps/web/src/checkers/use-checkers-project.ts',
      'apps/web/src/three-d/use-three-d-project.ts',
    ];
    expect(source(electronics)).toContain('localStorage');
    for (const editor of editors) {
      const code = source(editor);
      expect(code, editor).toContain('localStorage');
      expect(code, editor).toContain("from '../modules/use-minute-draft-save'");
      expect(code, editor).toContain('useMinuteDraftSave(');
    }
    for (const owner of [electronics, minuteSave]) {
      const code = source(owner);
      for (const method of ['addEventListener', 'removeEventListener']) {
        expect(code, owner).toContain(`document.${method}('visibilitychange'`);
        expect(code, owner).toContain(`window.${method}('pagehide'`);
      }
    }
  });

  it('stores a snapshot only for the revision represented by its canvas', () => {
    const repository = source('contexts/projects/infrastructure/pg-project.repository.ts');
    const client = source('apps/web/src/modules/project-snapshot.ts');
    expect(repository).toContain('AND d.revision=$9');
    expect(client).toContain('captured.sourceRevision');
    expect(client).toContain('registered.revision()');
  });
});
