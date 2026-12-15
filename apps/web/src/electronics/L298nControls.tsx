import type { ComponentResult } from '../api';

interface Props {
  readonly pullDowns: boolean;
  readonly onPullDowns: (enabled: boolean) => void;
  readonly measurement: ComponentResult | undefined;
}

export function L298nControls({ pullDowns, onPullDowns, measurement }: Props) {
  const driverRail = (pin: '+5V' | '+12V') =>
    Number(measurement?.terminalVoltages[pin]) - Number(measurement?.terminalVoltages.GND);
  const railLabel = (pin: '+5V' | '+12V') => {
    const voltage = driverRail(pin);
    if (!Number.isFinite(voltage)) return '—';
    if (pin === '+5V' && voltage < 4.5 && voltage >= 4.495) return '< 4,50 В';
    return voltage.toFixed(2).replace('.', ',') + ' В';
  };
  return (
    <>
      <label className="workbench-toggle-property">
        <span>IN1–IN4 · подтяжка к GND по 10 кОм</span>
        <input
          type="checkbox"
          data-testid="l298n-input-pull-downs"
          checked={pullDowns}
          onChange={(event) => onPullDowns(event.target.checked)}
        />
      </label>
      <p className="workbench-component-note">
        {pullDowns
          ? 'Модель добавляет четыре резистора. Кнопки от +5V к IN1 и IN2 управляют мотором A, к IN3 и IN4 — мотором B.'
          : 'Без подтяжки задайте уровень каждого входа. Для кнопок подключите каждый IN через 10 кОм к GND.'}
      </p>
      <p className="workbench-component-note">
        Для 4 × AA выберите «Свежие» и оставьте 5V_EN. Для внешнего ШИМ снимите ENA или ENB.
      </p>
      {measurement ? (
        <p className="workbench-component-note" data-testid="l298n-supply-status">
          VS {railLabel('+12V')} · Логика {railLabel('+5V')}
          {measurement.lit !== true && ' · Недостаточно питания для запуска'}
        </p>
      ) : null}
    </>
  );
}
