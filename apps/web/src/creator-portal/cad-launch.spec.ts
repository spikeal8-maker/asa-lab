// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseCadEditor, checkCadRelease } from './cad-launch';
import {
  creatorViewFromHash,
  creatorViewFromLocation,
  creatorViewToHash,
  creatorViewToHref,
} from './navigation';
import { orderModulesForCreation } from '../components/create-project-modal.model';

afterEach(() => {
  delete window.chooseAsaCadEditor;
  vi.unstubAllGlobals();
});

describe('ASA-CAD portal boundary', () => {
  it.each([
    '/#/3d/saved?returnTo=%2Fhome',
    '/#/home/saved?module=three-d',
    '/#/projects/saved/three-d?returnTo=%2Fhome',
    '/projects/saved/three-d?returnTo=%23%2Fhome',
    '/projects/saved/three-d/edit?returnTo=%2Fhome',
    '/3d/saved?returnTo=%2Fhome',
  ])('resolves old 3D bookmarks through the same project gate %s', (path) => {
    expect(creatorViewFromLocation(new URL(path, 'https://portal.invalid'))).toEqual({
      kind: 'editor',
      projectId: 'saved',
      moduleKey: 'three-d',
      returnTo: { kind: 'home' },
    });
  });
  it('keeps unsafe legacy destinations out of the hosted URL', () => {
    expect(creatorViewFromHash('#/3d/saved?returnTo=https%3A%2F%2Fother.invalid')).toMatchObject({
      returnTo: { kind: 'my-projects' },
    });
    expect(creatorViewFromHash('#/3d/%2e%2e')).toEqual({ kind: 'my-projects' });
    expect(creatorViewFromHash('#/3d/%xx')).toEqual({ kind: 'my-projects' });
  });
  it('offers only the hosted model creator alongside other subjects during the pilot', () => {
    const classic = { moduleKey: 'three-d', displayName: '3D' };
    const cad = {
      moduleKey: 'cad',
      displayName: 'ASA-CAD',
      availability: 'active',
      creatable: true,
    };
    const electronics = { moduleKey: 'electronics', displayName: 'Электроника' };
    expect(orderModulesForCreation([classic, cad, electronics])).toEqual([electronics, cad]);
  });
  it('loads the chooser only on demand and can retry after a failed asset', async () => {
    const chooser = () =>
      document.querySelector<HTMLScriptElement>('script[src="/cad/choose-editor.js"]');
    expect(chooser()).toBeNull();
    const offline = chooseCadEditor();
    chooser()!.dispatchEvent(new Event('error'));
    await expect(offline).rejects.toThrow();
    expect(chooser()).toBeNull();
    const retry = chooseCadEditor();
    window.chooseAsaCadEditor = vi.fn().mockResolvedValueOnce('fusion').mockResolvedValueOnce(null);
    chooser()!.dispatchEvent(new Event('load'));
    await expect(retry).resolves.toBe('fusion');
    await expect(chooseCadEditor()).resolves.toBeNull();
    expect(chooser()).toBeNull();
    expect(document.querySelector('script[src*=".wasm"]')).toBeNull();
  });

  it('rejects unexpected picker output', async () => {
    window.chooseAsaCadEditor = async () => '/other';
    await expect(chooseCadEditor()).rejects.toThrow();
  });

  it('checks the deployed contract instead of trusting a cached script', async () => {
    const release = {
      product: 'ASA-CAD',
      cadDocumentSchemaVersion: 4,
      editorRoute: '/cad/projects/:projectId',
      host: { asaLabProjectCore: true },
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('<html>SPA</html>'))
      .mockResolvedValueOnce(Response.json({ ...release, cadDocumentSchemaVersion: 5 }))
      .mockResolvedValueOnce(Response.json(release));
    vi.stubGlobal('fetch', fetch);
    await expect(checkCadRelease()).rejects.toThrow();
    await expect(checkCadRelease()).rejects.toThrow();
    await expect(checkCadRelease()).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      '/cad/asa-cad-release.json',
      expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
    );
  });

  it.each(['kompas', 'fusion', 'vassalite'] as const)(
    'links a new personal project to %s',
    (cadEditor) => {
      expect(
        creatorViewToHref({
          kind: 'editor',
          moduleKey: 'cad',
          projectId: 'new',
          cadEditor,
          returnTo: { kind: 'home' },
        }),
      ).toBe(`/cad/projects/new?editor=${cadEditor}&returnTo=%2Fhome`);
    },
  );

  it('returns a teacher to the same classroom or learner without putting names in the CAD URL', () => {
    const classroomId = '66d6315d-20b4-4d19-8f89-62a66cb38c69';
    const seatId = 'ecce3505-f688-4063-a891-84747ce19868';
    const room = { classroomId, classroomTitle: 'Черчение 5А' };
    const editor = { kind: 'editor', moduleKey: 'cad', projectId: 'saved' } as const;
    const teacher = { kind: 'classroom', ...room } as const;
    const path = `/classrooms/${classroomId}`;
    const launch = (returnTo: typeof teacher & { seatId?: string }) =>
      creatorViewToHref({ ...editor, returnTo });
    const cad = (returnTo: string) => '/cad/projects/saved?' + new URLSearchParams({ returnTo });
    expect(launch(teacher)).toBe(cad(path));
    expect(launch({ ...teacher, seatId })).toBe(cad(`${path}?seat=${seatId}`));
    expect(creatorViewFromHash(`#${path}?seat=${seatId}`)).toEqual({
      kind: 'classroom',
      classroomId,
      classroomTitle: 'Класс',
      seatId,
    });
    const learner = { ...teacher, seatId };
    expect(creatorViewFromHash(creatorViewToHash(learner))).toEqual(learner);
    expect(
      creatorViewToHref({ ...editor, returnTo: { kind: 'classroom-projects', ...room } }),
    ).toBe(cad(path + '/projects'));
    expect(launch({ ...teacher, classroomId: '../admin' })).toBe(cad('/projects'));
    expect(launch({ ...teacher, seatId: seatId + '&extra=1' })).toBe(cad(path));
    expect(creatorViewFromHash(`#${path}?seat=../x`)).not.toHaveProperty('seatId');
  });

  it('opens a saved CAD project with its persisted editor and resolves classic links separately', () => {
    const base = { kind: 'editor', projectId: 'saved', returnTo: { kind: 'my-projects' } } as const;
    expect(creatorViewToHref({ ...base, moduleKey: 'cad' })).toBe(
      '/cad/projects/saved?returnTo=%2Fprojects',
    );
    expect(creatorViewToHref({ ...base, moduleKey: 'three-d' })).toBe(
      '/#/projects/saved?module=three-d',
    );
    const classic = { moduleKey: 'three-d', displayName: '3D' };
    expect(
      orderModulesForCreation([classic, { moduleKey: 'cad', displayName: 'ASA-CAD' }]),
    ).toEqual([classic]);
  });
});
