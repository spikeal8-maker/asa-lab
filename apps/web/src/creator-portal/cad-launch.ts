export type CadEditor = 'kompas' | 'fusion' | 'vassalite';

export function isCadEditor(value: unknown): value is CadEditor {
  return value === 'kompas' || value === 'fusion' || value === 'vassalite';
}

type Picker = (options?: { withKind: true }) => Promise<unknown>;
export type CadChoice = { kind: 'part' | 'drawing' | 'assembly'; editor: CadEditor };
export function validCadChoice(value: unknown): value is CadChoice {
  if (!value || typeof value !== 'object') return false;
  const { kind, editor } = value as CadChoice;
  return (
    isCadEditor(editor) &&
    (kind === 'part' ||
      (kind === 'drawing' && editor !== 'vassalite') ||
      (kind === 'assembly' && editor === 'kompas'))
  );
}

declare global {
  interface Window {
    chooseAsaCadEditor?: Picker;
  }
}

// Only the tiny, same-origin chooser belongs on the portal page. The CAD
// runtime loads after navigation under its own browser isolation headers.
function loadPicker(): Promise<Picker> {
  if (typeof window.chooseAsaCadEditor === 'function')
    return Promise.resolve(window.chooseAsaCadEditor);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const finish = (loaded: boolean) => {
      window.clearTimeout(timer);
      script.remove();
      if (loaded && typeof window.chooseAsaCadEditor === 'function')
        resolve(window.chooseAsaCadEditor);
      else reject(new Error('CAD picker unavailable'));
    };
    const timer = window.setTimeout(() => finish(false), 15000);
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    script.src = '/cad/choose-editor.js';
    document.head.append(script);
  });
}

export async function chooseCadEditor(): Promise<CadEditor | null> {
  const pick = await loadPicker();
  const editor = await pick();
  if (editor === null || isCadEditor(editor)) return editor;
  throw new Error('Unknown CAD editor');
}

export async function chooseCadProject(): Promise<CadChoice | null> {
  const pick = await loadPicker();
  const choice = await pick({ withKind: true });
  if (choice === null || validCadChoice(choice)) return choice;
  if (isCadEditor(choice)) return { kind: 'part', editor: choice };
  throw new Error('Unknown CAD document');
}

// A cached chooser may outlive its deployment. Check the live hosted build
// before a create request, including when the gateway serves fallback HTML.
export async function checkCadRelease(): Promise<void> {
  const response = await fetch('/cad/asa-cad-release.json', {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('CAD unavailable');
  const release = await response.json();
  if (
    release?.product !== 'ASA-CAD' ||
    release.cadDocumentSchemaVersion !== 4 ||
    release.editorRoute !== '/cad/projects/:projectId' ||
    release.host?.asaLabProjectCore !== true
  )
    throw new Error('Incompatible CAD release');
}
