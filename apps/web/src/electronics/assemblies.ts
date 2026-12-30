import { roverBends } from './robot-wiring';
import type { SchematicDocument, SchematicComponent } from '../api';
import {
  FOUR_AA_PACKS,
  addComponentToDocument,
  terminalPositionInDocument,
} from './workbench-document';
import { rover } from './robot-assembly';
import { assemblyRouter } from './assembly-routing';
import { fourDigitAssembly, fourDigitBends } from './four-digit-assembly';

type Part = [
  string,
  string,
  number,
  number,
  Partial<Pick<SchematicComponent, 'value' | 'state' | 'stateProperties' | 'rotation' | 'name'>>?,
];
type Wire = [string, string, string, string, string?];
export interface Assembly {
  id: string;
  title: string;
  guide: string;
  parts: Part[];
  wires: Wire[];
}
const red = '#dc3038',
  black = '#283648',
  blue = '#1373cd',
  green = '#008562',
  orange = '#bf5800';
const pos = (a: string, p: string, b: string, q: string): Wire => [a, p, b, q, red];
const neg = (a: string, p: string, b: string, q: string): Wire => [a, p, b, q, black];
const battery: Part = ['bat', 'battery-holder-aa-4', 215, 285];
const led: Part = ['led', 'led-5mm', 705, 200];
const resistor: Part = ['r', 'resistor-axial', 495, 155, { value: 470 }];
const uno = (arduinoSource: string): Part => [
  'uno',
  'arduino-uno',
  320,
  340,
  { stateProperties: { arduinoSource } },
];
const scope = (waveform: string, title: string): Assembly => ({
  id: waveform,
  title,
  guide:
    'Запустите симуляцию. Сверьте частоту 100 Гц и размах 4 В на осциллографе. Значок у генератора показывает выбранную форму сигнала.',
  parts: [
    [
      'gen',
      'signal-generator',
      280,
      320,
      {
        state: true,
        value: 100,
        stateProperties: {
          outputEnabled: true,
          waveform,
          frequencyHz: 100,
          amplitudeVpp: 4,
          dcOffsetVolt: 1,
        },
      },
    ],
    [
      'scope',
      'oscilloscope',
      920,
      320,
      {
        state: true,
        stateProperties: {
          displayEnabled: true,
          timePerDivisionMs: 2,
          voltsPerDivision: 1,
          triggerLevelVolt: 0,
        },
      },
    ],
  ],
  wires: [['gen', 'signal', 'scope', 'signal', green], neg('gen', 'ground', 'scope', 'ground')],
});
const sensor = (hc: boolean): Assembly => ({
  id: hc ? 'hc' : 'ping',
  title: hc ? 'Расстояние · HC-SR04' : 'Дальномер · один сигнальный вывод',
  guide:
    'Запустите код и откройте монитор порта. Для 1 м длительность эха около 5800 мкс. Измените расстояние и сравните показания.',
  parts: [
    uno(
      'void setup() {\n  Serial.begin(9600);\n}\n\nvoid loop() {\n  pinMode(13,OUTPUT);\n  digitalWrite(13,LOW);\n  delayMicroseconds(2);\n  digitalWrite(13,HIGH);\n  delayMicroseconds(' +
        (hc ? '10' : '2') +
        ');\n  digitalWrite(13,LOW);\n  pinMode(' +
        (hc ? '2' : '13') +
        ',INPUT);\n  unsigned long duration =\n    pulseIn(' +
        (hc ? '2' : '13') +
        ',HIGH,30000);\n  Serial.println(duration);\n  delay(100);\n}',
    ),
    ['sensor', hc ? 'ultrasonic-hc-sr04' : 'ultrasonic-sensor', 885, 290],
  ],
  wires: [
    pos('uno', 'power-5v', 'sensor', 'vcc'),
    neg('uno', 'power-gnd-1', 'sensor', 'gnd'),
    ['uno', 'd13', 'sensor', hc ? 'trigger' : 'signal', green],
    ...(hc ? [['sensor', 'echo', 'uno', 'd2', blue] as Wire] : []),
  ],
});
// Position groups by function: power and logic on the left, motor above
// OUT1/OUT2. Both switches use the module’s own logic rail, never raw VS.
export function motorAssembly(
  motor: 'dc-motor' | 'gearmotor' | 'vibration-motor',
  four: boolean,
): Assembly {
  const geared = motor === 'gearmotor';
  const vibrates = motor === 'vibration-motor';
  const id = four ? 'reverse-four-' + motor : 'reverse';
  const parts: Part[] = [
    four
      ? [
          'bat',
          'battery-holder-aa-4',
          265,
          242,
          {
            value: FOUR_AA_PACKS[1].value,
            stateProperties: { internalResistanceOhm: FOUR_AA_PACKS[1].resistance },
          },
        ]
      : ['bat', 'battery-holder-aa-6', 265, 242],
    [
      'driver',
      'l298n-motor-driver',
      630,
      565,
      { stateProperties: { regulatorJumperInstalled: true } },
    ],
    [
      'motor',
      motor,
      geared ? 625 : 589,
      geared ? 235 : vibrates ? 236 : 320,
      { stateProperties: { mirrorX: !geared } },
    ],
    ['left', 'button-tactile-6mm', 248, 620],
    ['right', 'button-tactile-6mm', 393, 620],
    ['r1', 'resistor-axial', 261, 725, { value: 10000 }],
    ['r2', 'resistor-axial', 406, 725, { value: 10000 }],
  ];
  const wires: Wire[] = [
    pos('bat', 'BAT+', 'driver', '+12V'),
    neg('bat', 'BAT-', 'driver', 'GND'),
    ['driver', 'OUT1', 'motor', 'positive', blue],
    ['driver', 'OUT2', 'motor', 'negative', orange],
    pos('driver', '+5V', 'right', 'SW-A1'),
    pos('right', 'SW-A1', 'left', 'SW-A1'),
    ['left', 'SW-B1', 'driver', 'IN1', green],
    ['right', 'SW-B1', 'driver', 'IN2', blue],
    ['left', 'SW-B1', 'r1', 'lead-1', green],
    ['right', 'SW-B1', 'r2', 'lead-1', blue],
    neg('r1', 'lead-2', 'r2', 'lead-2'),
    neg('r2', 'lead-2', 'driver', 'GND'),
  ];
  if (vibrates) {
    parts.push([
      'limit',
      'resistor-axial',
      577,
      378,
      { value: 33, stateProperties: { powerRatingWatt: 0.5 } },
    ]);
    wires[2] = ['driver', 'OUT1', 'limit', 'lead-2', blue];
    wires.push(['limit', 'lead-1', 'motor', 'positive', blue]);
  }
  return {
    id,
    title:
      (geared ? 'Мотор-редуктор' : vibrates ? 'Вибромотор' : 'Двигатель') +
      ' · L298N · ' +
      (four ? '4 × AA' : '6 × AA'),
    guide:
      (four
        ? 'Один отсек 4 × AA питает всю схему. Без нагрузки на нём 6 В. Выберите стабилизатор LDO. Оставьте 5V_EN и ENA на месте. При просадке питания логики ниже 4,5 В мотор остановится. '
        : 'Шесть AA питают мотор и встроенный стабилизатор. ') +
      (vibrates ? 'В цепи вибромотора установлен резистор 33 Ом, 0,5 Вт. ' : '') +
      'Запустите симуляцию. Удерживайте одну кнопку, отпустите её и нажмите вторую для реверса.',
    parts,
    wires,
  };
}
function pairedGearmotors(): Assembly {
  const one = motorAssembly('gearmotor', true);
  return {
    id: 'reverse-pair',
    title: 'Два мотор-редуктора · L298N · 4 × AA',
    guide:
      'Один отсек питает оба мотора. Запустите симуляцию. Левая кнопка вращает оба мотора вперёд, правая — назад. Отпустите кнопки для остановки. Входы IN1 и IN3 соединены, как и IN2 и IN4.',
    parts: [...one.parts, ['second', 'gearmotor', 625, 887, { rotation: 180 }]],
    wires: [
      ...one.wires,
      ['driver', 'OUT3', 'second', 'positive', blue],
      ['driver', 'OUT4', 'second', 'negative', orange],
      ['driver', 'IN1', 'driver', 'IN3', green],
      ['driver', 'IN2', 'driver', 'IN4', blue],
    ],
  };
}

export const assemblies: Assembly[] = [
  fourDigitAssembly(),
  pairedGearmotors(),
  rover,
  motorAssembly('dc-motor', true),
  motorAssembly('gearmotor', true),
  motorAssembly('vibration-motor', true),
  motorAssembly('dc-motor', false),
  {
    id: 'fet',
    title: 'Полевой транзистор · ключ',
    guide:
      'Запустите симуляцию и удерживайте кнопку. Светодиод должен зажечься. Резистор 10 кОм разряжает затвор после отпускания.',
    parts: [
      battery,
      resistor,
      led,
      ['fet', 'transistor-fet', 705, 410],
      ['key', 'button-tactile-6mm', 460, 385],
      ['pull', 'resistor-axial', 480, 555, { value: 10000 }],
    ],
    wires: [
      pos('bat', 'BAT+', 'r', 'lead-1'),
      ['r', 'lead-2', 'led', 'anode'],
      ['led', 'cathode', 'fet', 'drain'],
      neg('fet', 'source', 'bat', 'BAT-'),
      pos('bat', 'BAT+', 'key', 'SW-A1'),
      ['key', 'SW-B1', 'fet', 'gate', green],
      ['key', 'SW-B1', 'pull', 'lead-1', green],
      neg('pull', 'lead-2', 'fet', 'source'),
    ],
  },
  ...(['sine', 'triangle', 'square'] as const).map((wave, i) =>
    scope(wave, ['Синусоида · 100 Гц', 'Треугольник · 100 Гц', 'Прямоугольные импульсы'][i]!),
  ),
  {
    id: 'servo',
    title: 'Сервопривод · два угла',
    guide:
      'После запуска рычаг поочерёдно поворачивается на 45° и 135°. В коде измените время удержания в миллисекундах.',
    parts: [
      uno(
        '#include <Servo.h>\nServo arm;\n\nvoid setup() {\n  arm.attach(3);\n}\n\nvoid loop() {\n  arm.write(45);\n  delay(1000);\n  arm.write(135);\n  delay(1000);\n}',
      ),
      ['arm', 'servo-motor', 885, 310],
    ],
    wires: [
      pos('uno', 'power-5v', 'arm', 'vcc'),
      neg('uno', 'power-gnd-1', 'arm', 'gnd'),
      ['uno', 'd3', 'arm', 'signal', orange],
    ],
  },
  sensor(true),
  sensor(false),
  {
    id: 'blink',
    title: 'Мигалка · Arduino',
    guide:
      'Светодиод горит полсекунды и полсекунды не горит. Измените delay в коде и запустите снова.',
    parts: [
      uno(
        'void setup() {\n  pinMode(8,OUTPUT);\n}\n\nvoid loop() {\n  digitalWrite(8,HIGH);\n  delay(500);\n  digitalWrite(8,LOW);\n  delay(500);\n}',
      ),
      ['r', 'resistor-axial', 750, 150, { value: 470 }],
      ['led', 'led-5mm', 940, 275],
    ],
    wires: [
      ['uno', 'd8', 'r', 'lead-1', green],
      ['r', 'lead-2', 'led', 'anode', red],
      neg('led', 'cathode', 'uno', 'power-gnd-1'),
    ],
  },
  {
    id: 'tone',
    title: 'Пьезоэлемент · нота ля',
    guide: 'Запустите симуляцию. Сигнал 440 Гц чередуется с паузой. Сравните с частотой 880 Гц.',
    parts: [
      uno(
        'void setup() {\n  pinMode(8,OUTPUT);\n}\n\nvoid loop() {\n  tone(8,440);\n  delay(500);\n  noTone(8);\n  delay(500);\n}',
      ),
      ['piezo', 'piezo-disc', 815, 320, { stateProperties: { piezoMode: 'passive' } }],
    ],
    wires: [
      ['uno', 'd8', 'piezo', 'positive', green],
      neg('uno', 'power-gnd-1', 'piezo', 'negative'),
    ],
  },
  {
    id: 'light',
    title: 'Светодиод и резистор',
    guide:
      'Запустите симуляцию. Светодиод светится постоянно. Увеличьте сопротивление с 470 Ом до 1 кОм и сравните ток.',
    parts: [battery, resistor, led],
    wires: [
      pos('bat', 'BAT+', 'r', 'lead-1'),
      ['r', 'lead-2', 'led', 'anode'],
      neg('led', 'cathode', 'bat', 'BAT-'),
    ],
  },
  {
    id: 'supply',
    title: 'Лабораторный источник · закон Ома',
    guide:
      'После запуска при 5 В на нагрузке 1 кОм ток около 5 мА. Уменьшите напряжение до 3 В и проверьте ток.',
    parts: [
      [
        'ps',
        'regulated-power-supply',
        320,
        300,
        { state: true, stateProperties: { outputEnabled: true } },
      ],
      ['r', 'resistor-axial', 880, 300, { value: 1000 }],
    ],
    wires: [pos('ps', 'positive', 'r', 'lead-1'), neg('ps', 'negative', 'r', 'lead-2')],
  },
  {
    id: 'bell',
    title: 'Звонок с кнопкой',
    guide:
      'Запустите симуляцию и удерживайте кнопку. Активный зуммер подаёт сигнал, пока цепь замкнута.',
    parts: [
      battery,
      ['key', 'button-tactile-6mm', 510, 145],
      ['bz', 'piezo-passive-buzzer', 765, 300, { stateProperties: { piezoMode: 'active' } }],
    ],
    wires: [
      pos('bat', 'BAT+', 'key', 'SW-A1'),
      ['key', 'SW-B1', 'bz', 'positive'],
      neg('bz', 'negative', 'bat', 'BAT-'),
    ],
  },
];
export function buildAssembly(base: SchematicDocument, recipe: Assembly): SchematicDocument {
  if (base.components.length || base.connections.length)
    throw new Error('Откройте пустой проект для сборки.');
  let doc = base;
  for (const [id, type, x, y, patch] of recipe.parts) {
    const { component, document } = addComponentToDocument(doc, type, { x, y }, id);
    Object.assign(component, {
      ...patch,
      stateProperties: { ...component.stateProperties, ...patch?.stateProperties },
    });
    if (type === 'l298n-motor-driver') {
      for (const [pin, key] of [
        ['ENA', 'enaJumperInstalled'],
        ['ENB', 'enbJumperInstalled'],
      ] as const) {
        if (component.stateProperties?.[key] === false && !component.pinIds?.includes(pin))
          component.pinIds = [...(component.pinIds ?? []), pin];
      }
    }
    doc = document;
  }
  const route = assemblyRouter(doc.components);
  function point(id: string, pin: string) {
    const part = doc.components.find((item) => item.id === id);
    if (!part?.pinIds?.includes(pin)) throw new Error('Не найден контакт ' + id + ' ' + pin);
    const p = terminalPositionInDocument(doc, part, pin);
    if (!p) throw new Error('Нет координат ' + pin);
    return p;
  }
  function bends(a: string, p: string, b: string, q: string) {
    const start = point(a, p),
      end = point(b, q);
    if (recipe.id === 'rover') return roverBends(a, p, b, start, end);
    if (recipe.id === 'four-digits') return fourDigitBends(a, p, b, q, start, end);
    if (
      ![
        'reverse',
        'reverse-four-dc-motor',
        'reverse-four-gearmotor',
        'reverse-four-vibration-motor',
        'reverse-pair',
      ].includes(recipe.id)
    )
      return route(start, end, a, b);
    const viaX = (x: number) => [
      { x, y: start.y },
      { x, y: end.y },
    ];
    const viaY = (y: number) => [
      { x: start.x, y },
      { x: end.x, y },
    ];
    // Use staggered turns for adjacent header pins. No routes through the motor,
    // power pack or button bodies, even for the wider six-cell holder.
    let turns: (typeof start)[];
    switch (a + ':' + p) {
      case 'bat:BAT+':
        turns = [
          { x: start.x, y: 64 },
          { x: recipe.id === 'reverse' ? 511 : 469, y: 64 },
          { x: recipe.id === 'reverse' ? 511 : 469, y: end.y },
        ];
        break;
      case 'bat:BAT-':
        turns = [
          { x: start.x, y: 42 },
          { x: recipe.id === 'reverse' ? 18 : 46, y: 42 },
          { x: recipe.id === 'reverse' ? 18 : 46, y: 405 },
          { x: 361, y: 405 },
          { x: 361, y: end.y },
        ];
        break;
      case 'driver:IN1':
      case 'driver:IN2':
        turns = viaX(p === 'IN1' ? 522 : 508);
        break;
      case 'driver:OUT3':
      case 'driver:OUT4':
        {
          const x = p === 'OUT3' ? 718 : 736,
            y = p === 'OUT3' ? 723 : 706;
          turns = [
            { x: start.x, y },
            { x, y },
            { x, y: end.y },
          ];
        }
        break;
      case 'driver:OUT1':
      case 'driver:OUT2':
        if (recipe.id === 'reverse-pair') {
          const x = p === 'OUT1' ? 517 : 501,
            y = p === 'OUT1' ? 440 : 423;
          turns = [
            { x: start.x, y },
            { x, y },
            { x, y: end.y },
          ];
          break;
        }
        turns =
          recipe.parts.find((part) => part[0] === 'motor')?.[1] === 'gearmotor'
            ? viaX(p === 'OUT1' ? 504 : 482)
            : viaY(p === 'OUT1' ? 417 : 430);
        break;
      case 'driver:+5V':
        turns = [{ x: end.x, y: start.y }];
        break;
      case 'right:SW-A1':
        turns = viaY(566);
        break;
      case 'left:SW-B1':
      case 'right:SW-B1':
        turns =
          b === 'driver'
            ? [{ x: start.x, y: end.y }]
            : [
                { x: start.x + 24, y: start.y },
                { x: start.x + 24, y: 668 },
                { x: end.x, y: 668 },
              ];
        break;
      case 'r1:lead-2':
        turns = viaY(782);
        break;
      case 'r2:lead-2':
        turns = [
          { x: start.x, y: 782 },
          { x: recipe.id === 'reverse' ? 18 : 46, y: 782 },
          { x: recipe.id === 'reverse' ? 18 : 46, y: 405 },
          { x: 361, y: 405 },
          { x: 361, y: end.y },
        ];
        break;
      case 'limit:lead-1':
        turns = viaY(323);
        break;
      default:
        return route(start, end, a, b);
    }
    return turns;
  }
  return {
    ...doc,
    connections: recipe.wires.map(([a, p, b, q, color = blue], i) => ({
      id: 'wire-' + i,
      from: { componentId: a, terminal: p },
      to: { componentId: b, terminal: q },
      color,
      vertices: bends(a, p, b, q),
    })),
  };
}
