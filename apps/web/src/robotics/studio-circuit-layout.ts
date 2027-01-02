import type { SchematicComponent, SchematicDocument } from '../api';
import { terminalPositionInDocument } from '../electronics/circuit-presentation';
import { catalogEntry, renderedSize } from '../electronics/component-catalog';
import type { Point } from '../electronics/workbench-geometry';

const ground = '#24374f';
const power = '#cf263e';
const logic = '#d95b19';

// Keep the transducer, controller, bridge and motors in separate lanes. Positions
// refer to the top left of each rotated catalogue part, not to its SVG origin.
function place(part: SchematicComponent, logicSwitch: boolean): SchematicComponent {
  const at = (x: number, y: number, rotation: 0 | 90 | 180 | 270 = 0) => ({
    ...part,
    position: { x, y },
    rotation,
  });
  switch (part.id) {
    case 'uno':
      return at(95, 420, 90);
    case 'sonar':
      return at(124, 936);
    case 'studio-l298n':
      return at(955, 522);
    case 'studio-power-switch':
      return logicSwitch ? at(861, 496, 180) : at(879, 351, 180);
    case 'left-motor':
      return at(970, 225, 270);
    case 'right-motor':
      return at(955, 815, 90);
    case 'battery': {
      const entry = catalogEntry(part);
      if (!entry) return part;
      const { width, height } = renderedSize(entry);
      return at(
        558 - width / 2,
        part.componentTypeId === 'battery-9v' ? 395 - height : 39,
        part.componentTypeId === 'battery-9v' ? 180 : 0,
      );
    }
    default:
      return part;
  }
}

// Only generated diagrams call this function. Do not edit the saved Arduino
// document or substitute coordinates for unavailable terminals.
export function layoutStudioCircuit(circuit: SchematicDocument): SchematicDocument {
  // Older assemblies switch the battery lead. Keep their factory routing
  // intact so that a hand-edited circuit can be distinguished from a preset.
  const logicSwitch = circuit.connections.some(
    ({ from, to }) =>
      (from.componentId === 'uno' &&
        to.componentId === 'studio-power-switch' &&
        to.terminal === 'common') ||
      (from.componentId === 'studio-power-switch' && to.terminal === '+5V'),
  );
  const components = circuit.components.map((part) => place(part, logicSwitch));
  const parts = new Map(components.map((part) => [part.id, part]));
  // Leave the actuator between ENA and the pair of motor supply wires.
  const groundX = logicSwitch ? 947 : 890;
  const powerX = logicSwitch ? 959 : 938;
  const connections = circuit.connections.map((wire) => {
    const pin = ({ componentId, terminal }: typeof wire.from) => {
      const part = parts.get(componentId);
      return part && terminalPositionInDocument({ components }, part, terminal);
    };
    const a = pin(wire.from);
    const b = pin(wire.to);
    if (!a || !b) return wire;
    const path = (color: string, ...vertices: Point[]) => ({ ...wire, color, vertices });
    const across = (color: string, y: number) => path(color, { x: a.x, y }, { x: b.x, y });
    const down = (color: string, x: number) => path(color, { x, y: a.y }, { x, y: b.y });
    const fromInside = (color: string, inside: number, y: number, outside: number) =>
      path(
        color,
        { x: inside, y: a.y },
        { x: inside, y },
        { x: outside, y },
        { x: outside, y: b.y },
      );
    const ping = parts.get('sonar')?.componentTypeId === 'ultrasonic-sensor';
    const pp3 = parts.get('battery')?.componentTypeId === 'battery-9v';
    switch (wire.to.terminal) {
      case 'OUT1':
        return path(
          '#068473',
          { x: a.x, y: 355 },
          { x: 1115, y: 355 },
          { x: 1115, y: 465 },
          { x: b.x, y: 465 },
        );
      case 'OUT2':
        return across('#295477', 490);
      case 'OUT3':
        return across('#1178b3', 790);
      case 'OUT4':
        return across('#6748aa', 765);
      // Route alternate signals from the inside of the two pin rows.
      // This keeps the original Arduino numbering and avoids wire crossings.
      case 'IN1':
        return path(
          '#137c68',
          { x: 530, y: a.y },
          { x: 530, y: 735 },
          { x: 997, y: 735 },
          { x: 997, y: b.y },
        );
      case 'IN2':
        return fromInside('#198ac0', 326, 500, 760);
      case 'IN3':
        return fromInside('#7b48aa', 339, 521, 700);
      case 'IN4':
        return down('#bf457f', 640);
      case 'ENA':
        return fromInside('#c07815', 307, 479, 820);
      case 'ENB':
        return down('#586031', 580);
      case 'GND':
        return pp3
          ? path(ground, { x: a.x, y: 435 }, { x: groundX, y: 435 }, { x: groundX, y: b.y })
          : path(
              ground,
              { x: a.x - 38, y: a.y },
              { x: a.x - 38, y: 27 },
              { x: 236, y: 27 },
              { x: 236, y: 396 },
              { x: 406, y: 396 },
              { x: 406, y: 432 },
              { x: groundX, y: 432 },
              { x: groundX, y: b.y },
            );
      case '+5V':
        if (logicSwitch)
          return path(logic, { x: a.x, y: 448 }, { x: 935, y: 448 }, { x: 935, y: b.y });
        return path(
          logic,
          { x: 163, y: a.y },
          { x: 163, y: 452 },
          { x: 857, y: 452 },
          { x: 857, y: b.y },
        );
      case '+12V': {
        const supplyY = wire.from.componentId === 'battery' ? (pp3 ? 414 : 14) : 290;
        return path(
          power,
          { x: a.x, y: supplyY },
          { x: powerX, y: supplyY },
          { x: powerX, y: b.y },
        );
      }
      case 'common':
        if (logicSwitch)
          return path(logic, { x: 163, y: a.y }, { x: 163, y: 448 }, { x: b.x, y: 448 });
        return pp3
          ? path(
              power,
              { x: a.x, y: 414 },
              { x: 775, y: 414 },
              { x: 775, y: 309 },
              { x: b.x, y: 309 },
            )
          : across(power, 14);
      case 'negative':
      case 'BAT-':
        return pp3
          ? path(
              ground,
              { x: 51, y: a.y },
              { x: 51, y: 400 },
              { x: b.x - 29, y: 400 },
              { x: b.x - 29, y: b.y },
            )
          : path(
              ground,
              { x: 51, y: a.y },
              { x: 51, y: 383 },
              { x: 214, y: 383 },
              { x: 214, y: 13 },
              { x: b.x, y: 13 },
            );
      case 'vcc':
        return path(
          logic,
          { x: 94, y: a.y },
          { x: 94, y: 669 },
          { x: 148, y: 669 },
          { x: 148, y: 872 },
          { x: 64, y: 872 },
          { x: 64, y: ping ? 1131 : 1105 },
          { x: b.x, y: ping ? 1131 : 1105 },
        );
      case 'gnd':
        return ping
          ? path(
              ground,
              { x: 173, y: a.y },
              { x: 173, y: 903 },
              { x: 88, y: 903 },
              { x: 88, y: 1084 },
              { x: b.x, y: 1084 },
            )
          : path(
              ground,
              { x: 173, y: a.y },
              { x: 173, y: 829 },
              { x: 381, y: 829 },
              { x: 381, y: 1085 },
              { x: b.x, y: 1085 },
            );
      // The D13 trace changes sides in the free gaps between Uno sockets.
      // Keep at least one full wire diameter between each line and adjacent pins.
      case 'trigger':
      case 'signal':
        return path(
          '#007796',
          { x: 351, y: a.y },
          { x: 351, y: 649 },
          { x: 387, y: 649 },
          { x: 387, y: 694.24 },
          { x: 346, y: 694.24 },
          { x: 346, y: 706.94 },
          { x: 387, y: 706.94 },
          { x: 387, y: 719.64 },
          { x: 346, y: 719.64 },
          { x: 346, y: 745 },
          { x: 462, y: 745 },
          { x: 462, y: 1120 },
          { x: b.x, y: 1120 },
        );
      case 'd2':
        return path('#96428f', { x: a.x, y: 1101 }, { x: 424, y: 1101 }, { x: 424, y: b.y });
      default:
        return wire;
    }
  });
  return { ...circuit, components, connections };
}
