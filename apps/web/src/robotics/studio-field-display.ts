import { useLayoutEffect, useState } from 'react';
export interface FieldGuides {
  range: 'always' | 'off';
  lineSensors: boolean;
  zoneNumbers: boolean;
  finishEffects: boolean;
  trail: boolean;
  start: boolean;
  labels: boolean;
  zones: boolean;
}
export const defaultFieldGuides: FieldGuides = {
  range: 'off',
  lineSensors: false,
  zoneNumbers: true,
  finishEffects: true,
  trail: true,
  start: true,
  labels: true,
  zones: true,
};

export function displayPreferences(raw: string | null) {
  const guides = { ...defaultFieldGuides };
  try {
    const saved = JSON.parse(raw ?? 'null');
    if (saved?.range === 'always') guides.range = 'always';
    for (const k of Object.keys(guides) as (keyof FieldGuides)[]) {
      if (k !== 'range' && typeof saved?.[k] === 'boolean') guides[k] = saved[k];
    }
    return { guides, grid: saved?.grid !== false };
  } catch {
    return { guides, grid: true };
  }
}
function readDisplay(key: string) {
  try {
    return displayPreferences(window.localStorage.getItem(key));
  } catch {
    return displayPreferences(null);
  }
}
export function useFieldDisplay(projectId: string) {
  const key = 'asa-lab:robotics:field-display:v1:' + projectId;
  const [value, setValue] = useState(() => readDisplay(key));
  useLayoutEffect(() => setValue(readDisplay(key)), [key]);
  function update(guides: FieldGuides, grid: boolean) {
    setValue({ guides, grid });
    try {
      window.localStorage.setItem(key, JSON.stringify({ ...guides, grid }));
    } catch {
      /* The current session can still use the display settings. */
    }
  }
  return {
    ...value,
    setGuides: (guides: FieldGuides) => update(guides, value.grid),
    setGrid: (grid: boolean) => update(value.guides, grid),
  };
}
