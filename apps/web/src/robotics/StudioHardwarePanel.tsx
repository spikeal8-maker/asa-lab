import { STUDIO_MOTION_RPM, type StudioAssemblyDocument } from '@asa-lab/robotics/document';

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
  error,
  onEdit,
}: {
  assembly: StudioAssemblyDocument;
  error: string | null;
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
        ['A', 'Захват · ручная проверка'],
        ['B', 'Левое колесо'],
        ['C', 'Правое колесо'],
        ['S3', 'Цвет · ручная проверка'],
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
          ? 'Кинематическая модель. При 100% мощности принято ' +
            String(STUDIO_MOTION_RPM[id]) +
            ' об/мин.'
          : 'Программа управляет суставами. Основание закреплено.'}{' '}
        Ток, момент и обмен Serial не рассчитываются.
      </p>
      <dl>
        {points.map(([key, label]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
      <button type="button" className="robotics-button" onClick={onEdit}>
        Открыть сборку
      </button>
    </section>
  );
}
