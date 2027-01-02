import type { RoboticsProject } from './document.js';

type Circuit = RoboticsProject['circuit'];

/** Split the generated motor supply lead. Logic power and the common ground stay connected. */
export function withStudioSwitch(circuit: Circuit, enabled: boolean): Circuit {
  const feed = circuit.connections.find(
    ({ from, to }) =>
      from.componentId === 'battery' && to.componentId === 'studio-l298n' && to.terminal === '+12V',
  );
  if (!feed) return circuit;
  const id = 'studio-power-switch';
  return {
    ...circuit,
    components: [
      ...circuit.components,
      {
        id,
        kind: 'switch',
        componentTypeId: 'switch-spst',
        variantId: 'switch-spst',
        electricalModelId: 'spst-switch',
        electricalModelVersion: 1,
        modelProfileId: 'slide-switch-spst',
        modelProfileVersion: 1,
        name: 'Питание двигателей',
        position: { x: 630, y: 240 },
        rotation: 0,
        value: 0,
        // The catalogue represents the left (closed) position as false.
        state: !enabled,
        stateProperties: { contactState: enabled ? 'closed' : 'open' },
        pinIds: ['throw-left', 'common'],
      },
    ],
    connections: circuit.connections.flatMap((wire) =>
      wire === feed
        ? [
            {
              id: 'studio-wire-switch',
              from: feed.from,
              to: { componentId: id, terminal: 'common' },
            },
            { ...feed, from: { componentId: id, terminal: 'throw-left' } },
          ]
        : [wire],
    ),
  };
}
