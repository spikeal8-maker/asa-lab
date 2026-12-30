import { describe, expect, it } from 'vitest';
import {
  creatorViewToHash,
  creatorViewFromHash,
  creatorViewToHref,
  creatorViewFromLocation,
} from './navigation';

describe('projects across classes', () => {
  const returnTo = { kind: 'classrooms', tab: 'projects' } as const;
  it('keeps projects separate from the default class list', () => {
    expect(creatorViewFromHash(creatorViewToHash(returnTo))).toEqual(returnTo);
    expect(creatorViewFromHash('#/classrooms?tab=unknown')).toEqual({ kind: 'classrooms' });
  });
  it.each(['electronics', 'blocks', 'robotics', 'three-d'])(
    'retains the return tab across a fresh %s editor load',
    (moduleKey) => {
      const editor = {
        kind: 'editor' as const,
        moduleKey,
        projectId: '30000000-0000-4000-8000-0123456789ab',
        returnTo,
      };
      const url = new URL(creatorViewToHref(editor), 'https://example.test');
      expect(creatorViewFromLocation(url)).toMatchObject(editor);
    },
  );
  it('passes the return address to CAD without student details', () => {
    const url = new URL(
      creatorViewToHref({ kind: 'editor', moduleKey: 'cad', projectId: 'id', returnTo }),
      'https://example.test',
    );
    expect(url.searchParams.get('returnTo')).toBe('/classrooms?tab=projects');
  });
});
