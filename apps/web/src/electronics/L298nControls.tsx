import type { ComponentResult, SchematicComponent } from '../api';

interface Props {
  readonly running: boolean;
  readonly properties: SchematicComponent['stateProperties'];
  readonly onJumper: (
    property: 'enaJumperInstalled' | 'enbJumperInstalled' | 'regulatorJumperInstalled',
    installed: boolean,
  ) => void;
  readonly onLowDropout: (enabled: boolean) => void;
  readonly onPullDowns: (enabled: boolean) => void;
  readonly measurement: ComponentResult | undefined;
}
export function L298nControls({
  properties,
  running,
  onJumper,
  onLowDropout,
  onPullDowns,
  measurement,
}: Props) {
  const pullDowns = properties?.inputPullDowns === true;
  const lowDropout = properties?.lowDropoutRegulator === true;
  const onboard = properties?.regulatorJumperInstalled !== false;
  const driverRail = (pin: '+5V' | '+12V') =>
    Number(measurement?.terminalVoltages[pin]) - Number(measurement?.terminalVoltages.GND);
  const railLabel = (pin: '+5V' | '+12V') => {
    const voltage = driverRail(pin);
    if (!Number.isFinite(voltage)) return '—';
    if (pin === '+5V' && voltage < 4.5 && voltage >= 4.495) return '< 4,50 В';
    return voltage.toFixed(2).replace('.', ',') + ' В';
  };
  return (
    <fieldset
      className="workbench-state-controls workbench-primary-controls workbench-l298n-jumpers"
      data-testid="l298n-jumper-controls"
      disabled={running}
    >
      <legend>Управление L298N</legend>
      {(
        [
          ['enaJumperInstalled', 'ENA', 'Канал A'],
          ['enbJumperInstalled', 'ENB', 'Канал B'],
          ['regulatorJumperInstalled', '5V_EN', 'Внутренние 5 В'],
        ] as const
      ).map(([property, pin, caption]) => (
        <label key={property} className="workbench-toggle-property">
          <span>
            <b>{pin}</b>
            {caption}
          </span>
          <input
            type="checkbox"
            data-testid={'l298n-jumper-' + property}
            checked={properties?.[property] !== false}
            onChange={(event) => onJumper(property, event.target.checked)}
          />
        </label>
      ))}

      {onboard && (
        <label>
          <span>Стабилизатор 5 В</span>
          <select
            value={lowDropout ? 'ldo' : '78M05'}
            onChange={(event) => onLowDropout(event.target.value === 'ldo')}
          >
            <option value="ldo">LDO · малое падение</option>
            <option value="78M05">78M05 · 7–12 В</option>
          </select>
        </label>
      )}
      <label className="workbench-toggle-property">
        <span>
          <b>IN1–IN4</b>Подтяжка к GND · 10 кОм
        </span>
        <input
          type="checkbox"
          data-testid="l298n-input-pull-downs"
          checked={pullDowns}
          onChange={(event) => onPullDowns(event.target.checked)}
        />
      </label>
      <p className="workbench-component-note">
        {pullDowns
          ? 'IN1 и IN2 управляют мотором A, IN3 и IN4 — мотором B. Задайте уровни с Arduino или через кнопки от +5V.'
          : 'Без подтяжки задайте уровень каждого входа. Для кнопок подключите каждый IN через 10 кОм к GND.'}
      </p>
      <p className="workbench-component-note">
        {!onboard
          ? 'Подайте внешние 5 В на +5V с общим GND.'
          : lowDropout
            ? 'Питание моторов — VS и GND. LDO питает логику от того же источника, например 4 × AA или 2 × 18650.'
            : 'Для 78M05 используйте 7–12 В на VS. Для 4 × AA выберите LDO.'}
      </p>
      {measurement ? (
        <p className="workbench-component-note" data-testid="l298n-supply-status">
          VS {railLabel('+12V')} · Логика {railLabel('+5V')}
          {(measurement.lit !== true || measurement.energized === false) &&
            ' · Недостаточно питания для запуска'}
        </p>
      ) : null}
    </fieldset>
  );
}
