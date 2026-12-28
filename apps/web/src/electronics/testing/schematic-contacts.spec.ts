import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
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
    const lever = (label: string) => html.split(label + '</text>')[1]?.split('</g>')[0];
    expect(lever('SA1')).toContain(state ? 'M-11 0L10 -11' : 'M-11 0H11');
    expect(lever('SB1')).toContain(state ? 'M-11 0H11' : 'M-11 0L10 -11');
  },
);
