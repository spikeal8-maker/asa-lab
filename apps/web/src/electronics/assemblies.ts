import type { SchematicDocument, SchematicComponent } from '../api';
import { addComponentToDocument, terminalPositionInDocument } from './workbench-document';
import { assemblyRouter } from './assembly-routing';

type Part = [
  string,
  string,
  number,
  number,
  Partial<Pick<SchematicComponent, 'value' | 'state' | 'stateProperties'>>?,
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
export const assemblies: Assembly[] = [
  {
    id: 'reverse',
    title: 'Реверс двигателя · L298N',
    guide:
      'Запустите симуляцию. Удерживайте по очереди левую и правую кнопки. Мотор меняет направление. При отпускании он замедляется. Питание 6×AA, входы IN1 и IN2 подтянуты к земле через 10 кОм.',
    parts: [
      ['bat', 'battery-holder-aa-6', 295, 215],
      ['driver', 'l298n-motor-driver', 870, 230],
      ['motor', 'dc-motor', 1190, 230],
      ['left', 'button-tactile-6mm', 470, 525],
      ['right', 'button-tactile-6mm', 710, 525],
      ['r1', 'resistor-axial', 470, 670, { value: 10000 }],
      ['r2', 'resistor-axial', 710, 670, { value: 10000 }],
    ],
    wires: [
      pos('bat', 'BAT+', 'driver', '+12V'),
      neg('bat', 'BAT-', 'driver', 'GND'),
      ['driver', 'OUT1', 'motor', 'positive', blue],
      ['driver', 'OUT2', 'motor', 'negative', orange],
      pos('driver', '+5V', 'left', 'SW-A1'),
      pos('left', 'SW-A1', 'right', 'SW-A1'),
      ['left', 'SW-B1', 'driver', 'IN1', green],
      ['right', 'SW-B1', 'driver', 'IN2', blue],
      ['left', 'SW-B1', 'r1', 'lead-1', green],
      ['right', 'SW-B1', 'r2', 'lead-1', blue],
      neg('r1', 'lead-2', 'r2', 'lead-2'),
      neg('r2', 'lead-2', 'driver', 'GND'),
    ],
  },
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
  return {
    ...doc,
    connections: recipe.wires.map(([a, p, b, q, color = blue], i) => ({
      id: 'wire-' + i,
      from: { componentId: a, terminal: p },
      to: { componentId: b, terminal: q },
      color,
      vertices: route(point(a, p), point(b, q), a, b),
    })),
  };
}
