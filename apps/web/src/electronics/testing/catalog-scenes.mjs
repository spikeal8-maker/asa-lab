/* global structuredClone */
// Test-only circuits for the live editor. Every case has a distinct electrical load or path.

import { assemblies, buildAssembly } from '../assemblies';

const positive = '#cf3038',
  ground = '#243850',
  link = '#037966',
  blue = '#2462be';
const wire = (from, to, color = link) => [...from.split(':'), ...to.split(':'), color];
const resistor = (id, x, y, value = 470) => [id, 'resistor-axial', x, y, { value }];
const meter = (x, y) => ['meter', 'multimeter', x, y];
const led = (x, y) => ['led', 'led-5mm', x, y];
const sw = ['switch-spst', 'switch-spdt', 'button-tactile-6mm'];
const pressed = { state: true, stateProperties: { contactState: 'pressed' } };
const blank = {
  schemaVersion: 4,
  components: [],
  connections: [],
  simulation: { running: false, maxIterations: 24 },
  viewport: { x: 0, y: 0, zoom: 1 },
};
export function galleryScenes() {
  const scenes = [];
  function scene(id, title, guide, parts, wires, target, metric) {
    const doc = buildAssembly(blank, { id, title, guide, parts, wires });
    scenes.push({ id, title, guide, doc, target, metric });
  }
  function supply(n, x = 420, y = 500) {
    const aa = typeof n === 'number',
      ps = n === 'ps';
    return {
      source: [
        'bat',
        aa ? 'battery-holder-aa-' + n : ps ? 'regulated-power-supply' : 'battery-' + n,
        x,
        y,
        ps ? { state: true, stateProperties: { outputEnabled: true } } : {},
      ],
      p: aa ? 'bat:BAT+' : 'bat:positive',
      m: aa ? 'bat:BAT-' : 'bat:negative',
    };
  }
  for (const n of [1, 2, 3, 4, 6, 8, '3v', '9v', 'ps']) {
    const { source, p, m } = supply(n, 420, n === 'ps' ? 160 : 500);
    const label =
      typeof n === 'number'
        ? n + ' × AA'
        : n === 'ps'
          ? 'Блок питания'
          : n === '3v'
            ? 'Батарея 3 В'
            : 'Крона';
    scene(
      'volts-' + n,
      label + ' · напряжение',
      'Щупы подключены к полюсам источника. Сравните показание прибора с напряжением питания.',
      [source, meter(420, n === 'ps' ? 360 : 200)],
      [wire(p, 'meter:v-ohm-ma', positive), wire(m, 'meter:com', ground)],
      'meter',
      'measuredValue',
    );
  }
  function series(id, title, guide, n, parts, contacts, target, metric = 'current') {
    const board = parts.some((part) => part[0] === 'board');
    const { source, p, m } = supply(n, board ? 520 : 420, n === 'ps' ? 485 : board ? 755 : 525);
    const edges = [];
    let last = p;
    for (const [j, [part, a, b]] of contacts.entries()) {
      edges.push(wire(last, part + ':' + a, j ? link : positive));
      last = part + ':' + b;
    }
    scene(id, title, guide, [source, ...parts], [...edges, wire(last, m, ground)], target, metric);
  }
  const r = ['r', 'lead-1', 'lead-2'],
    l = ['led', 'anode', 'cathode'],
    motor = ['motor', 'positive', 'negative'],
    lamp = ['lamp', 'L2', 'L1'];
  const bulb = ['lamp', 'incandescent-lamp', 350, 215];
  const key = (i, x = 525, y = 215) => [
    'key',
    sw[i],
    x,
    y,
    [
      { state: false, stateProperties: { contactState: 'closed' } },
      { state: true, stateProperties: { selectedThrow: 'right' } },
      pressed,
    ][i],
  ];
  const poles = (i) =>
    i === 2 ? ['key', 'SW-A1', 'SW-B1'] : ['key', 'common', i ? 'throw-right' : 'throw-left'];
  series(
    'divider',
    'Делитель напряжения',
    'Два резистора 1 и 2,2 кОм соединены последовательно. Ток через них одинаков.',
    1,
    [resistor('r', 480, 220, 1000), resistor('r2', 360, 220, 2200)],
    [r, ['r2', 'lead-1', 'lead-2']],
    'r',
  );
  for (const [i, t] of ['vibration-motor', 'dc-motor', 'gearmotor'].entries()) {
    const name = ['Вибромотор', 'Двигатель', 'Мотор-редуктор'][i];
    const pos = i === 2 ? ['motor', t, 360, 182] : ['motor', t, 380, 215];
    series(
      'drive-' + i,
      name + ' · прямое питание',
      'Мотор подключён к источнику напрямую.',
      i === 2 ? 4 : 2,
      [['motor', t, 420, i === 2 ? 165 : 210]],
      [motor],
      'motor',
      i ? 'motorRpm' : 'current',
    );
    series(
      'key-' + i,
      name + ' · управление',
      i === 2
        ? 'В цепь питания включён кнопочный контакт.'
        : i === 0
          ? 'Под нагрузкой напряжение CR2032 падает. Ток есть, но его недостаточно для пуска вибромотора. Сравните с двумя AA.'
          : 'Двигатель продолжает вращаться при просадке напряжения CR2032. Сравните обороты с питанием от двух AA.',
      i === 2 ? 4 : '3v',
      [pos, key(i, i === 2 ? 550 : 510)],
      [poles(i), motor],
      'motor',
      i ? 'motorRpm' : 'current',
    );
  }
  for (const button of [true, false]) {
    series(
      button ? 'vibration-key' : 'vibration-r',
      'Вибромотор · ' + (button ? 'кнопка' : 'резистор'),
      'Питание от двух AA через резистор 22 Ом.' + (button ? ' В цепь добавлена кнопка.' : ''),
      2,
      [
        ['motor', 'vibration-motor', 355, 215],
        resistor('r', 525, 210, 22),
        ...(button ? [key(2, 440, 120)] : []),
      ],
      [r, ...(button ? [poles(2)] : []), motor],
      'motor',
    );
  }
  series(
    'lamp',
    'Свет по кнопке',
    'Ток через нить идёт при нажатии кнопки.',
    3,
    [bulb, key(2)],
    [poles(2), lamp],
    'lamp',
  );
  series(
    'bell',
    'Звонок с выключателем',
    'Замкнутый контакт подаёт питание на активный зуммер.',
    4,
    [
      ['bz', 'piezo-passive-buzzer', 350, 200, { stateProperties: { piezoMode: 'active' } }],
      key(0),
    ],
    [poles(0), ['bz', 'positive', 'negative']],
    'bz',
    'frequencyHz',
  );
  series(
    'buzzer',
    'Сигнал от батареи',
    'Активный зуммер подключён напрямую, без выключателя.',
    3,
    [['bz', 'piezo-passive-buzzer', 420, 200, { stateProperties: { piezoMode: 'active' } }]],
    [['bz', 'positive', 'negative']],
    'bz',
    'frequencyHz',
  );
  for (const i of [0, 1]) {
    const type = i ? 'diode-do41' : 'diode-do35',
      label = i ? 'DO-41' : 'DO-35';
    const diode = ['d', type, 420, 155],
      d = ['d', 'anode', 'cathode'];
    series(
      'rect-' + i,
      label + ' · прямое включение',
      'Ток через диод ограничен резистором 1 кОм.',
      i ? 8 : '9v',
      [resistor('r', 550, 225, 1000), diode],
      [r, d],
      'd',
    );
    series(
      'pilot-' + i,
      label + ' · индикатор',
      'Светодиод добавлен последовательно с диодом и резистором.',
      i ? 6 : 4,
      [resistor('r', 550, 225, 1000), diode, led(310, 215)],
      [r, d, l],
      'led',
    );
    const c = i ? 'green' : 'red';
    series(
      'rgb-' + i,
      i ? 'Зелёный канал с переключателем' : 'Красный канал RGB',
      'Ток идёт через отдельный вывод RGB-светодиода и резистор 470 Ом.',
      i ? 4 : 3,
      [['rgb', 'rgb-led', 335, 200], resistor('r', 530, 205), ...(i ? [key(1, 430, 130)] : [])],
      [r, ...(i ? [poles(1)] : []), ['rgb', c, 'common']],
      'r',
    );
    series(
      'digit-' + i,
      i ? 'Сегмент b через кнопку' : 'Сегмент a от батареи',
      'Подключён один сегмент с отдельным ограничительным резистором ' +
        (i ? '220' : '470') +
        ' Ом.',
      i ? 2 : 3,
      [
        ['digit', 'seven-segment-display', 330, 225],
        resistor('r', 535, 205, i ? 220 : 470),
        ...(i ? [key(2, 440, 110)] : []),
      ],
      [r, ...(i ? [poles(2)] : []), ['digit', i ? 'top-5' : 'top-4', 'bottom-3']],
      'r',
    );
    const cap = ['cap', 'electrolytic-capacitor', 335, 210];
    series(
      'charge-' + i,
      i ? 'Заряд через выключатель' : 'Заряд через резистор',
      'Ток зарядки уменьшается со временем. Сравните напряжение на конденсаторе.',
      i ? 2 : '3v',
      [cap, resistor('r', 530, 200, 1000), ...(i ? [key(0, 420, 130)] : [])],
      [r, ...(i ? [poles(0)] : []), ['cap', 'positive', 'negative']],
      'cap',
      'voltageDrop',
    );
    const photo = [
      'sun',
      'photoresistor',
      345,
      205,
      { stateProperties: { illumination: i ? 1 : 0 } },
    ];
    series(
      'sun-' + i,
      i ? 'Световой индикатор' : 'Датчик в темноте',
      i ? 'При освещении ток идёт через светодиод.' : 'Фоторезистор ограничивает ток делителя.',
      3,
      [photo, resistor('r', 530, 205, 1000), ...(i ? [led(435, 135)] : [])],
      [r, ...(i ? [l] : []), ['sun', 'lead-1', 'lead-2']],
      'r',
    );
  }
  for (const [i, size] of ['small', 'medium', 'large'].entries()) {
    const x = 520,
      board = ['board', 'breadboard-' + size, x, 210],
      n = [17, 30, 63][i];
    const a = ['board', 'A1', 'E1'],
      b = ['board', 'E' + n, 'A' + n];
    const text = 'Контакты A и E одного столбца соединены внутри платы. ';
    series(
      size + '-led',
      'Макетка · индикатор',
      text + 'Ток проходит через резистор и светодиод.',
      3,
      [board, resistor('r', x + 70, 435), led(x - 70, 435)],
      [b, r, l, a],
      'led',
    );
    series(
      size + '-lamp',
      'Макетка · лампа',
      text + 'В этой цепи нагрузкой служит лампа.',
      2,
      [board, ['lamp', 'incandescent-lamp', x, 470]],
      [b, lamp, a],
      'lamp',
    );
  }

  for (const alt of [false, true]) {
    const { source, p, m } = supply(3, 420, 610);
    const suffix = alt ? 'meter' : 'load';
    for (const [kind, name] of [
      ['potentiometer', 'Потенциометр'],
      ['soil-moisture-sensor', 'Влажность почвы'],
      ['temperature-sensor', 'Температура'],
      ['pir-sensor', 'Датчик движения'],
    ]) {
      const pot = kind === 'potentiometer',
        pir = kind === 'pir-sensor',
        tmp = kind === 'temperature-sensor';
      const [inPin, outPin, common] = pot
        ? ['terminal-1', 'wiper', 'terminal-2']
        : tmp
          ? ['pin-1', 'pin-2', 'pin-3']
          : ['vcc', 'signal', 'gnd'];
      const sensor = [
        'sensor',
        kind,
        330,
        225,
        pot
          ? { wiperPosition: alt ? 0.75 : 0.25 }
          : pir
            ? { stateProperties: { motionDetected: alt } }
            : {},
      ];
      const parts = [source, sensor, alt ? meter(615, 240) : resistor('r', 580, 270, 47000)];
      const wires = [
        wire(p, 'sensor:' + inPin, positive),
        wire(m, 'sensor:' + common, ground),
        wire('sensor:' + outPin, alt ? 'meter:v-ohm-ma' : 'r:lead-1'),
        wire(m, alt ? 'meter:com' : 'r:lead-2', ground),
      ];
      if (pir) {
        parts.push(resistor('pilot', 710, 440, 1000), led(710, 580));
        wires.push(
          wire('sensor:signal', 'pilot:lead-1'),
          wire('pilot:lead-2', 'led:anode'),
          wire('led:cathode', m, ground),
        );
      }
      scene(
        kind + '-' + suffix,
        name + (alt ? ' · измерение' : ' · нагрузка'),
        (alt ? 'Мультиметр измеряет выходное напряжение.' : 'К выходу подключён резистор 47 кОм.') +
          (pir
            ? ' Светодиод подключён к OUT через 1 кОм. При обнаружении движения он загорается. Движение ' +
              (alt ? 'есть.' : 'отсутствует.')
            : pot
              ? ' Положение движка ' + (alt ? '75 %.' : '25 %.')
              : ''),
        parts,
        wires,
        alt ? 'meter' : 'r',
        alt ? 'measuredValue' : 'voltageDrop',
      );
    }
    for (const kind of ['npn', 'pnp', 'fet']) {
      const pnp = kind === 'pnp',
        fet = kind === 'fet',
        ctrl = fet ? 'gate' : 'base';
      const parts = [
        source,
        ['t', 'transistor-' + kind, 360, 280],
        resistor('b', 555, 285, 10000),
        resistor('r', 210, 155, 1000),
        led(215, 295),
      ];
      const wires = [
        wire('b:lead-2', 't:' + ctrl, blue),
        wire(pnp ? p : m, 't:' + (fet ? 'source' : 'emitter'), pnp ? positive : ground),
        wire(pnp ? 't:collector' : p, 'r:lead-1', positive),
        wire('r:lead-2', 'led:anode'),
        wire('led:cathode', pnp ? m : 't:' + (fet ? 'drain' : 'collector'), pnp ? ground : link),
      ];
      if (alt) {
        parts.push(key(2, 555, 155));
        wires.push(
          wire(pnp ? m : p, 'key:SW-A1', pnp ? ground : positive),
          wire('key:SW-B1', 'b:lead-1', blue),
        );
      } else wires.push(wire(pnp ? m : p, 'b:lead-1', pnp ? ground : positive));
      scene(
        kind + '-' + suffix,
        kind.toUpperCase() + (alt ? ' · кнопочный ключ' : ' · постоянное смещение'),
        alt
          ? 'Кнопка замыкает управляющую цепь транзистора.'
          : 'Управляющий вывод подключён через резистор 10 кОм.',
        parts,
        wires,
        'led',
        'current',
      );
    }
    const recipe = (id) => structuredClone(assemblies.find((a) => a.id === id));
    const wave = recipe(alt ? 'triangle' : 'sine');
    wave.parts[0].splice(2, 2, 350, 180);
    wave.parts[1].splice(2, 2, 350, 600);
    if (alt) {
      wave.parts.push(resistor('r', 565, 405, 10000));
      wave.wires.push(wire('gen:signal', 'r:lead-1'), wire('gen:ground', 'r:lead-2', ground));
    }
    scene(
      wave.id,
      wave.title,
      alt
        ? 'Параллельно входу осциллографа включена нагрузка 10 кОм.'
        : 'Генератор подключён непосредственно к осциллографу.',
      wave.parts,
      wave.wires,
      'scope',
      'oscilloscopeFrequencyHz',
    );
    for (const [index, driverId] of [
      'reverse',
      'reverse-four-gearmotor',
      'reverse-four-dc-motor',
      'reverse-four-vibration-motor',
    ].entries()) {
      const drive = recipe(driverId);
      drive.parts.find((a) => a[0] === (alt ? 'right' : 'left'))[4] = pressed;
      const doc = buildAssembly(blank, drive);
      scenes.push({
        id: index === 0 ? 'reverse-' + suffix : driverId + '-' + suffix,
        title: drive.title + (alt ? ' · назад' : ' · вперёд'),
        guide: drive.guide,
        doc,
        target: 'motor',
        metric: 'motorRpm',
      });
    }
    for (const id of ['servo', 'hc', 'ping', 'tone']) {
      const sample = recipe(id),
        sensor = id === 'hc' || id === 'ping';
      sample.parts[0].splice(2, 2, 335, 515);
      sample.parts[1].splice(2, 2, 330, 175);
      if (sensor) sample.parts[1][4] = { stateProperties: { distanceMeters: alt ? 2 : 1 } };
      if (alt) {
        sample.parts.push(resistor('pilot', 575, 280, 1000), led(585, 500));
        sample.wires.push(
          wire('uno:d7', 'pilot:lead-1', positive),
          wire('pilot:lead-2', 'led:anode'),
          wire('led:cathode', 'uno:power-gnd-1', ground),
        );
        const props = sample.parts[0][4].stateProperties;
        props.arduinoSource = props.arduinoSource
          .replace('void setup() {', 'void setup() {\n  pinMode(7,OUTPUT);')
          .replace('void loop() {', 'void loop() {\n  digitalWrite(7,HIGH);')
          .replace('Serial.println(duration);', 'Serial.println(duration);\n  digitalWrite(7,LOW);')
          .replace('arm.write(135);', 'digitalWrite(7,LOW);\n  arm.write(135);')
          .replace('noTone(8);', 'digitalWrite(7,LOW);\n  noTone(8);')
          .replace('440', '880')
          .replace('write(45)', 'write(120)');
      }
      scene(
        id + '-' + suffix,
        sample.title + (alt ? ' · с индикатором' : ''),
        (sensor
          ? 'Расстояние ' + (alt ? '2 м.' : '1 м.')
          : id === 'servo'
            ? 'Углы ' + (alt ? '120° и 135°.' : '45° и 135°.')
            : 'Звук ' + (alt ? '880' : '440') + ' Гц чередуется с паузой.') +
          (alt ? ' Индикатор на D7 показывает первую фазу цикла.' : ''),
        sample.parts,
        sample.wires,
        sensor ? 'sensor' : id === 'tone' ? 'piezo' : 'arm',
        sensor ? 'echo' : id === 'tone' ? 'frequencyHz' : 'angle',
      );
    }
  }
  series(
    'ps-led',
    'Индикатор питания',
    'Регулируемый источник питает светодиод через резистор 470 Ом.',
    'ps',
    [resistor('r', 530, 205), led(340, 200)],
    [r, l],
    'led',
  );
  series(
    'aa-drive',
    'Двигатель · переключатель и две AA',
    'Тот же переключатель и двигатель, но с питанием от двух AA вместо дисковой батареи.',
    2,
    [['motor', 'dc-motor', 355, 215], key(1, 510)],
    [poles(1), motor],
    'motor',
    'motorRpm',
  );
  series(
    'aa-vibration',
    'Вибромотор · выключатель и резистор',
    'Две AA, выключатель и токоограничивающий резистор 22 Ом.',
    2,
    [['motor', 'vibration-motor', 355, 215], resistor('r', 525, 210, 22), key(0, 440, 120)],
    [r, poles(0), motor],
    'motor',
  );
  return scenes;
}
