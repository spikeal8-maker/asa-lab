import type { RoboticsDistanceMeasurement } from './world';
import { STUDIO_MOTION_RPM, type StudioAssemblyDocument } from '@asa-lab/robotics/document';
import type { RoboticsPose, RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import { ev3SensorPoint, sampleEv3Floor } from './studio-ev3-preview';

export function armSequenceSummary(assembly: StudioAssemblyDocument) {
  const id = assembly.selected;
  if (id === 'round' || id === 'ev3' || id === 'user') return '';
  return (
    assembly.armProgram?.[id]
      ?.map(
        (pose, i) =>
          String(i + 1) +
          '. ' +
          pose.angles.map((angle) => String(Math.round(angle)) + '°').join('  ') +
          '  ·  ' +
          String(pose.durationMs / 1000) +
          ' с',
      )
      .join('\n') || 'Добавьте позы в разделе «Код»'
  );
}
export function StudioHardwarePanel({
  assembly,
  field,
  pose,
  error,
  distance,
  onEdit,
}: {
  assembly: StudioAssemblyDocument;
  field: RoboticsWorldDocument['field'];
  pose: RoboticsPose;
  error: string | null;
  distance?: RoboticsDistanceMeasurement;
  onEdit: () => void;
}) {
  const id = assembly.selected;
  const ev3 = id === 'ev3';

  const wheeled = ev3 || id === 'round';
  const report = id === 'round' ? assembly.rovers?.round : assembly.rovers?.user;
  const attached = (slot: string, label: string) =>
    report?.parts?.[slot] === null ? 'Снят' : label;
  const points = ev3
    ? [
        ['A', 'Подъёмник · угол 0–105°'],
        ['B', 'Левое колесо'],
        ['C', 'Правое колесо'],
        ['S3', 'Цвет · справа'],
        ...(assembly.ev3S2 === false ? [] : [['S2', 'Цвет · слева']]),
        ['S4', 'Дальномер'],
      ]
    : id === 'round' || id === 'user'
      ? [
          ['MCU', attached('controller', 'Arduino Uno')],
          ['DRV', attached('driver', 'L298N')],
          [
            'PWR',
            report?.powerSwitchOn === false && report.parts?.powerSwitch !== null
              ? 'Выключено'
              : attached('battery', 'Источник питания'),
          ],
          ['L', attached('motorLeft', 'Левый мотор')],
          ['R', attached('motorRight', 'Правый мотор')],
          [
            'S',
            attached('sensor', report?.parts?.sensor === 'sensor-ping3' ? 'PING)))' : 'HC-SR04'),
          ],
        ]
      : [
          ['J1', 'Поворот основания'],
          ['J2', 'Плечо'],
          ['J3', 'Предплечье'],
          ['J4', 'Кисть'],
          ...(id === 'arm-parallel' ? [] : [['J5', 'Поворот инструмента']]),
        ];
  return (
    <section className="studio-hardware" aria-label="Устройства сборки">
      <strong>
        {ev3
          ? 'LEGO Education EV3'
          : id === 'round'
            ? 'Круглая N20'
            : id === 'user'
              ? 'Авторская TT'
              : 'Манипулятор'}
      </strong>
      {error && <p role="status">{error}</p>}
      <p>
        {wheeled
          ? 'Скорость без нагрузки при полной мощности — ' +
            String(STUDIO_MOTION_RPM[id]) +
            ' об/мин.'
          : 'Программа управляет суставами. Основание закреплено.'}{' '}
        Ток и обмен Serial в этой модели не рассчитываются.
      </p>
      <dl>
        {points.map(([key, label]) => {
          const surface =
            key === 'S3' || key === 'S2'
              ? sampleEv3Floor(field, ev3SensorPoint(pose, key === 'S2' ? 1 : 0))
              : null;
          return (
            <div key={key}>
              <dt>{key}</dt>
              <dd>
                {label}
                {(key === 'S4' || key === 'S') && label !== 'Снят' && distance && (
                  <output aria-label="Показание дальномера на поле">
                    {' · '}
                    {distance.status === 'ok'
                      ? (distance.distanceMeters * 100).toLocaleString('ru-RU', {
                          maximumFractionDigits: 1,
                        }) + ' см'
                      : distance.status === 'no-echo'
                        ? 'Нет эха'
                        : 'Вне диапазона'}
                  </output>
                )}
                {surface && (
                  <output aria-label={`Цвет ${key} на поле`}>
                    {surface.kind === 'outside' ? (
                      ' · вне поля'
                    ) : (
                      <>
                        <span
                          className="studio-s3-color"
                          style={{ backgroundColor: surface.color }}
                        />
                        {surface.color} · {surface.kind === 'mark' ? 'разметка' : 'пол'}
                      </>
                    )}
                  </output>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <button type="button" className="robotics-button" onClick={onEdit}>
        Открыть сборку
      </button>
    </section>
  );
}
