// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { StudioAssemblyList } from '../StudioAssemblyList';
import { assemblyCsv, assemblyItems } from '../studio-assembly-list';
import { fittingLabels, type Fitting } from '../studio-fittings';
import { bareChassis } from '../studio-garage';
import { roverInspector, type StudioRoverPreset } from '../studio-rover';

function fitting(type: Fitting['type'], index: number): Fitting {
  return { id: 'm3-' + index, type, x: index * 5, y: 0, z: 0 };
}

describe('Studio assembly parts list', () => {
  it.each(['user', 'round'] as const)(
    'matches the installed %s catalogue and counts sets once',
    (model) => {
      const rows = assemblyItems(model);
      const codes = roverInspector(model)
        .slots.map(({ installed }) => installed)
        .filter(Boolean);
      expect(rows.map(({ code }) => code)).toEqual([...new Set(codes)]);
      const counts = Object.fromEntries(rows.map(({ code, quantity }) => [code, quantity]));
      expect(counts).toMatchObject({
        'lineSensor-tcrt5000-analog': 2,
        'fasteners-m3-kit': 1,
        ...(model === 'round'
          ? {
              'motor-n20': 2,
              'wheel-n20-42': 2,
              'mount-n20-round': 2,
              'standoffs-hex-35': 4,
              'caster-riser-round': 1,
              'battery-2x18650-longmount': 1,
            }
          : {
              'motor-tt': 2,
              'wheel-tt65': 2,
              'mount-user-tt': 4,
              'standoffs-hex-30': 4,
              'caster-riser-user': 4,
              'battery-2x18650': 1,
            }),
      });
      expect(rows.filter(({ unit }) => unit === 'компл.')).toEqual([
        expect.objectContaining({ code: 'fasteners-m3-kit' }),
      ]);
    },
  );

  it('tracks replacements, empty slots and sensor count without changing the preset', () => {
    const rows = assemblyItems('user', {
      parts: { motorRight: null, wheelLeft: null, sensor: 'sensor-ping3', fasteners: null },
      lineSensorCount: 3,
    });
    const counts = Object.fromEntries(rows.map(({ code, quantity }) => [code, quantity]));
    expect(counts).toMatchObject({
      'motor-tt': 1,
      'wheel-tt65': 1,
      'sensor-ping3': 1,
      'lineSensor-tcrt5000-analog': 3,
    });
    expect(counts).not.toHaveProperty('sensor-hcsr04');
    expect(counts).not.toHaveProperty('fasteners-m3-kit');
    expect(assemblyItems('user').find(({ code }) => code === 'motor-tt')?.quantity).toBe(2);
  });

  it('counts additional M3 fittings by type and requires a mounting plate', () => {
    const types = Object.keys(fittingLabels) as Fitting['type'][];
    const fittings = [...types.map(fitting), fitting('screw8', 20)];
    const rows = assemblyItems('round', { ...bareChassis('round'), fittings });
    expect(rows).toHaveLength(types.length + 1);
    expect(rows[0]?.code).toBe('chassis-round-160');
    for (const code of types) {
      expect(rows.find((row) => row.code === code)).toEqual({
        code,
        label: fittingLabels[code],
        quantity: code === 'screw8' ? 2 : 1,
        unit: 'шт.',
      });
    }
    expect(
      assemblyItems('round', { parts: { ...bareChassis('round').parts, chassis: null }, fittings }),
    ).toEqual([]);
  });

  it('writes BOM, CRLF and Russian Excel fields and neutralises spreadsheet formulas', () => {
    const rows = assemblyItems('user', bareChassis('user'));
    const csv = assemblyCsv('Мой; "ТТ"\r\nРобот', rows);
    expect(csv).toBe(
      '\uFEFF"Робот";"Код в ASA Lab";"Деталь";"Количество";"Единица"\r\n' +
        '"Мой; ""ТТ"" Робот";"chassis-user-platform-wide";"Основание 148 мм · авторское";"1";"шт."\r\n',
    );
    for (const prefix of ['=', '\t +', ' -', '\u200b@', '\uFEFF＝']) {
      expect(assemblyCsv(prefix + '1', rows).split('\r\n')[1]).toMatch(/^"'/u);
    }
  });

  it('opens on demand, respects export permissions and downloads the current copy locally', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => 'blob:assembly');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = revokeObjectURL;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const container = document.createElement('div');
    const root = createRoot(container);
    function render(model: StudioRoverPreset, allowExport: boolean) {
      act(() =>
        root.render(
          createElement(StudioAssemblyList, {
            name: 'Мой робот',
            model,
            settings: bareChassis(model),
            allowExport,
          }),
        ),
      );
    }
    try {
      render('user', false);
      const details = container.querySelector('details')!;
      expect(details.open).toBe(false);
      expect(container.querySelector('table')).toBeNull();
      act(() => {
        details.open = true;
        details.dispatchEvent(new Event('toggle'));
      });
      expect(container.textContent).toContain('chassis-user-platform-wide');
      expect(container.querySelector('button')).toBeNull();
      render('round', true);
      expect(container.textContent).toContain('chassis-round-160');
      expect(container.textContent).not.toContain('chassis-user-platform-wide');
      act(() => container.querySelector('button')!.click());
      expect(createObjectURL).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'text/csv;charset=utf-8' }),
      );
      expect(click.mock.instances[0]).toMatchObject({
        download: 'asa-lab-n20.csv',
        href: 'blob:assembly',
      });
      expect(document.querySelector('a[download]')).toBeNull();
      act(() => vi.advanceTimersByTime(1000));
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:assembly');
    } finally {
      act(() => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
