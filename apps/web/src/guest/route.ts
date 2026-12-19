// Accept the guest simulator's numeric language only. Never pass the user's
// source, comments, arbitrary Python, or JSON into the project editor.
export function translateTrack(values: unknown[]) {
  const [source, , , obstacle, sonar, , , wheel = 65, margin = 25] = values;
  if (
    typeof source !== 'string' ||
    source.length > 8192 ||
    (obstacle !== 0 && obstacle !== 1) ||
    (sonar !== 0 && sonar !== 1) ||
    typeof wheel !== 'number' ||
    !Number.isFinite(wheel) ||
    wheel < 45 ||
    wheel > 90 ||
    typeof margin !== 'number' ||
    !Number.isFinite(margin) ||
    margin < 5 ||
    margin > 70
  )
    throw new Error('Проверьте параметры маршрута в мастерской.');

  const python = [
    'from asa_robot import motors, sensors, wait',
    '# Исходный маршрут: колесо ' + wheel + ' мм. В Studio — штатное шасси TT.',
    '# Уточните время движения и поворотов по пробному запуску на поле.',
  ];
  let position = { xMeters: 0.4, yMeters: 0.4 };
  let heading = 0;
  let count = 0;
  const lines = [];
  for (const raw of source.split('\n')) {
    const text = raw.split('#')[0]!.trim();
    if (!text) continue;
    const match = /^(drive|left|right)\s*\(\s*(\d{1,3}(?:\.\d{1,3})?)\s*\)$/.exec(text);
    if (!match || +match[2]! <= 0 || +match[2]! > 360 || ++count > 30)
      throw new Error(
        'Проверьте команды в мастерской. Допустимо до 30 команд drive, left и right.',
      );
    const name = match[1]!;
    const amount = Number(match[2]);
    python.push('', '# ' + name + '(' + amount + ')');
    if (name !== 'drive') {
      heading += ((name === 'left' ? 1 : -1) * amount * Math.PI) / 180;
      python.push(
        'motors.turn("' + name + '", 18)',
        'wait(' + Math.max(0.035, amount / 170).toFixed(4) + ')',
      );
    } else {
      const end = {
        xMeters: position.xMeters + (Math.cos(heading) * amount) / 100,
        yMeters: position.yMeters + (Math.sin(heading) * amount) / 100,
      };
      const inside = (p: typeof end) =>
        p.xMeters >= 0 && p.xMeters <= 3.3 && p.yMeters >= 0 && p.yMeters <= 1.7;
      if (amount >= 2.01 && inside(position) && inside(end)) {
        lines.push({
          kind: 'line',
          id: 'track-' + count,
          color: '#0877B3',
          start: position,
          end,
          widthMeters: 0.012,
        });
      }
      position = end;
      // The guest runs at 48 cm/s with 65 mm wheels. Studio simulates motor
      // load and traction, so this is a calibration starting point only.
      const seconds = amount / 48;
      if (sonar) {
        const steps = Math.ceil(seconds / 0.08);
        python.push(
          'for _ in range(' + steps + '):',
          '    if sensors.distance_cm() > ' + margin + ':',
          '        motors.wheels(45, 45)',
          '    else:',
          '        motors.stop()',
          '    wait(' + (seconds / steps).toFixed(6) + ')',
        );
      } else {
        python.push('motors.wheels(45, 45)', 'wait(' + seconds.toFixed(6) + ')');
      }
    }
    python.push('motors.stop()');
  }
  if (!count) throw new Error('Добавьте хотя бы одну команду движения.');
  return {
    python: python.join('\n') + '\n',
    initialPose: { xMeters: 0.4, yMeters: 0.4, headingRadians: 0 },
    field: {
      widthMeters: 3.3,
      heightMeters: 1.7,
      gridMeters: 0.1,
      balls: [],
      bodies: [],
      obstacles: obstacle
        ? [
            {
              id: 'obstacle',
              label: 'Препятствие',
              xMeters: 1.58,
              yMeters: 0.78,
              widthMeters: 0.14,
              heightMeters: 0.14,
              verticalHeightMeters: 0.22,
            },
          ]
        : [],
      floorMarks: [
        ...lines,
        {
          id: 'finish',
          kind: 'area',
          label: 'Финиш',
          color: '#F2A51A',
          xMeters: 2.81,
          yMeters: 1.21,
          widthMeters: 0.18,
          heightMeters: 0.18,
        },
      ],
    },
  };
}
