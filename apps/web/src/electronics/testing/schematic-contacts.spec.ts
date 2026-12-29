import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { CircuitSymbol } from '../circuit-symbols';
import { SchematicView } from '../AlternateWorkbenchViews';

it.each([false, true])(
  'shows opposite contact positions for an SPST slider and a push button with state %s',
  (state) => {
    const document = {
      components: [
        { id: 'sa', kind: 'switch', componentTypeId: 'switch-spst', state },
        { id: 'sb', kind: 'button', state },
      ],
      connections: ['common', 'throw-left'].map((terminal, i) => ({
        from: { componentId: 'sa', terminal },
        to: { componentId: 'sb', terminal: i ? 'SW-B1' : 'SW-A1' },
      })),
    };
    const html = renderToStaticMarkup(
      createElement(SchematicView, { document, controller: {} } as unknown as Parameters<
        typeof SchematicView
      >[0]),
    );
    expect(html.match(/stroke-dasharray="3 3"/g)).toHaveLength(1);
    expect(html.includes('translate(0 6)')).toBe(state);
    const lever = (label: string) => html.split(label + '</text>')[1]?.split('</g>')[0];
    expect(lever('SA1')).toContain(state ? 'M-12 0L12 -12' : 'M-12 0H12');
    expect(lever('SB1')).toContain(state ? 'M-12 0H12' : 'M-12 0L12 -12');
  },
);

it('maps the actual catalog ids to separate polarized, light, motor and sound symbols', () => {
  const components = [
    { id: 'cap', kind: 'capacitor', componentTypeId: 'electrolytic-capacitor' },
    { id: 'disc', kind: 'piezo', componentTypeId: 'piezo-disc' },
    { id: 'buzzer', kind: 'piezo', componentTypeId: 'piezo-passive-buzzer' },
    { id: 'motor', kind: 'motor', componentTypeId: 'dc-motor' },
    { id: 'source', kind: 'signal-generator', componentTypeId: 'signal-generator', value: 1000 },
    { id: 'lamp', kind: 'led', componentTypeId: 'led-5mm' },
  ];
  const document = {
    components,
    connections: components.map((part, i) => {
      const next = components[(i + 1) % components.length]!;
      return {
        from: {
          componentId: part.id,
          terminal: part.kind === 'led' ? 'anode' : part.id === 'source' ? 'signal' : 'positive',
        },
        to: {
          componentId: next.id,
          terminal: next.kind === 'led' ? 'cathode' : next.id === 'source' ? 'ground' : 'negative',
        },
      };
    }),
  };
  const html = renderToStaticMarkup(
    createElement(SchematicView, { document, controller: {} } as unknown as Parameters<
      typeof SchematicView
    >[0]),
  );
  for (const code of ['C', 'BQ', 'HA', 'M', 'G', 'HL']) {
    expect(html).toContain(code + '1</text>');
    expect(html).toContain('data-symbol="' + code + '"');
  }
  // Keep the frequency label below the return lead at y=20, even at 18px.
  expect(html).toContain('<text y="39">1000 Гц</text>');
  expect(html).toContain('M-21 -10h8m-4 -4v8'); // positive plate
  expect(html).toContain('M-30 0H-10M-10 -12V12M-4 -12H4V12H-4Z'); // electrode gap
  expect(html).toContain('A15 15 0 0 1 -15 -21Z'); // buzzer arc
  expect(html).toContain('M-21 -3H-15V3H-21Z'); // motor brush
  expect(html).toContain('M-6 8H6'); // DC
  expect(html).toContain('M5 -17L12 -24'); // emission
});

it.each([
  ['M', 'negative', '-90', '90'],
  ['M', 'positive', '90', '-90'],
  ['G', 'signal', '-90', '90'],
  ['G', 'ground', '90', '-90'],
])(
  'keeps the %s glyph upright when the vertical branch starts at %s',
  (kind, leadingPin, rotation, correction) => {
    const html = renderToStaticMarkup(
      createElement(CircuitSymbol, { kind, leadingPin, closed: false, vertical: true }),
    );
    expect(html).toContain('<g transform="rotate(' + rotation + ')"');
    expect(html).toContain('<path transform="rotate(' + correction + ')"');
  },
);
