import type { Assembly } from './assemblies';
import { liIonHolders } from './li-ion-holder';
import { roverSketch } from './robot-sketch';

const battery = liIonHolders.find((holder) => holder.id === 'li-ion-18650-2')!;
const power = '#d03336',
  ground = '#24374f',
  logic = '#d95b19';
const left = '#087f75',
  right = '#285ab9',
  sensor = '#7642ab';
const wheel = { outputLoadTorqueNewtonMeter: 0.025 };

export const rover: Assembly = {
  id: 'rover',
  title: 'Робот · линия, препятствия и захват',
  guide:
    'Питание от 2 × 18650. Запустите симуляцию. Светлый фон под обоими датчиками — прямо, тёмный слева или справа — поворот, оба тёмные — стоп. При препятствии ближе 20 см спереди робот сдаёт назад, если сзади свободно. Меняйте расстояния и отражение на датчиках. В монитор порта отправьте букву F или B для движения, L или R для разворота, S для остановки, A для автоматики. U и D поднимают и опускают рычаг, O и C открывают и закрывают захват. В мониторе видны расстояния в см, A0/A1 и команды колёс.',
  parts: [
    [
      'uno',
      'arduino-uno',
      512,
      468,
      {
        name: 'Arduino Uno · робот',
        stateProperties: {
          arduinoCodeMode: 'text',
          arduinoWorkspace: '',
          arduinoSource: roverSketch,
          arduinoBaudRate: 9600,
        },
      },
    ],
    [
      'driver',
      'l298n-motor-driver',
      1040,
      480,
      {
        stateProperties: {
          enaJumperInstalled: false,
          enbJumperInstalled: false,
          regulatorJumperInstalled: true,
          inputPullDowns: true,
          lowDropoutRegulator: true,
        },
      },
    ],
    [
      'pack',
      battery.holder,
      146,
      517,
      {
        name: battery.label,
        value: battery.value,
        stateProperties: {
          cellFormat: '18650',
          internalResistanceOhm: battery.resistance,
          maxContinuousCurrentAmp: 2.55,
        },
      },
    ],
    [
      'wheelL',
      'gearmotor',
      1010,
      220,
      { name: 'Левое колесо', rotation: 90, stateProperties: { ...wheel, mirrorX: true } },
    ],
    [
      'wheelR',
      'gearmotor',
      1020,
      865,
      { name: 'Правое колесо', rotation: 90, stateProperties: wheel },
    ],
    [
      'front',
      'ultrasonic-hc-sr04',
      571,
      100,
      { name: 'Спереди · HC-SR04', stateProperties: { distanceMeters: 1 } },
    ],
    [
      'rear',
      'ultrasonic-sensor',
      786,
      869,
      { name: 'Сзади · PING', rotation: 180, stateProperties: { distanceMeters: 0.5 } },
    ],
    ['lift', 'servo-motor', 172, 127, { name: 'Подъём', rotation: 180 }],
    ['claw', 'servo-motor', 331, 127, { name: 'Захват', rotation: 180 }],
    ['lineL', 'line-sensor', 460, 827, { name: 'Линия слева · A0' }],
    ['lineR', 'line-sensor', 575, 827, { name: 'Линия справа · A1' }],
  ],
  wires: [
    ['uno', 'vin', 'driver', '+12V', power],
    ['pack', 'BAT-', 'uno', 'power-gnd-1', ground],
    ['pack', 'BAT+', 'uno', 'vin', power],
    ['uno', 'power-gnd-1', 'driver', 'GND', ground],
    ['driver', 'OUT1', 'wheelL', 'positive', left],
    ['driver', 'OUT2', 'wheelL', 'negative', ground],
    ['driver', 'OUT3', 'wheelR', 'positive', right],
    ['driver', 'OUT4', 'wheelR', 'negative', ground],
    ['uno', 'd4', 'driver', 'IN1', left],
    ['uno', 'd7', 'driver', 'IN2', left],
    ['uno', 'd8', 'driver', 'IN3', right],
    ['uno', 'd12', 'driver', 'IN4', right],
    ['uno', 'd5', 'driver', 'ENA', left],
    ['uno', 'd6', 'driver', 'ENB', right],
    ['uno', 'd9', 'lift', 'signal', sensor],
    ['uno', 'd10', 'claw', 'signal', sensor],
    ['uno', 'd13', 'front', 'trigger', '#007796'],
    ['uno', 'd2', 'front', 'echo', sensor],
    ['uno', 'd3', 'rear', 'signal', sensor],
    ['uno', 'a0', 'lineL', 'wiper', left],
    ['uno', 'a1', 'lineR', 'wiper', right],
    ['driver', '+5V', 'front', 'vcc', logic],
    ['driver', 'GND', 'front', 'gnd', ground],
    ['front', 'vcc', 'claw', 'vcc', logic],
    ['front', 'gnd', 'claw', 'gnd', ground],
    ['claw', 'vcc', 'lift', 'vcc', logic],
    ['claw', 'gnd', 'lift', 'gnd', ground],
    ['driver', '+5V', 'rear', 'vcc', logic],
    ['driver', 'GND', 'rear', 'gnd', ground],
    ['rear', 'vcc', 'lineR', 'terminal-2', logic],
    ['rear', 'gnd', 'lineR', 'terminal-1', ground],
    ['lineR', 'terminal-2', 'lineL', 'terminal-2', logic],
    ['lineR', 'terminal-1', 'lineL', 'terminal-1', ground],
  ],
};
