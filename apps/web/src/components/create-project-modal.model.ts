import { projectEntries } from '../games/game-catalog';

const CREATE_PROJECT_ORDER: Readonly<Record<string, number>> = {
  electronics: 0,
  'three-d': 1,
  cad: 1,
};

/** The creation chooser has a deliberate learning order; the global catalog does not. */
export function orderModulesForCreation<
  T extends { readonly moduleKey: string; readonly displayName: string },
>(modules: readonly T[]): T[] {
  const active = modules.some(
    (m) =>
      m.moduleKey === 'cad' &&
      'creatable' in m &&
      m.creatable &&
      'availability' in m &&
      m.availability === 'active',
  );
  return projectEntries(modules)
    .filter((module) => module.moduleKey !== (active ? 'three-d' : 'cad'))
    .sort((left, right) => {
      const priority =
        (CREATE_PROJECT_ORDER[left.moduleKey] ?? 100) -
        (CREATE_PROJECT_ORDER[right.moduleKey] ?? 100);
      return priority || left.displayName.localeCompare(right.displayName, 'ru');
    });
}
