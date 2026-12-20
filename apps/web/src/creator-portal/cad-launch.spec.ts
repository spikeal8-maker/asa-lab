// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseCadEditor, checkCadRelease } from './cad-launch';
import { creatorViewToHref } from './navigation';
import { orderModulesForCreation } from '../components/create-project-modal.model';

afterEach(() => {
  delete window.chooseAsaCadEditor;
  vi.unstubAllGlobals();
});

describe('ASA-CAD portal boundary', () => {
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

  it('links a saved CAD project to the chooser and leaves classic projects and classroom creation intact', () => {
    const base = { kind: 'editor', projectId: 'saved', returnTo: { kind: 'my-projects' } } as const;
    expect(creatorViewToHref({ ...base, moduleKey: 'cad' })).toBe(
      '/cad/projects/saved?editor=choose&returnTo=%2Fprojects',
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
