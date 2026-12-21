export type CadEditor = 'kompas' | 'fusion' | 'vassalite';

export function isCadEditor(value: unknown): value is CadEditor {
  return value === 'kompas' || value === 'fusion' || value === 'vassalite';
}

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
