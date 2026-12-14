export function PirSensorControls({
  motionDetected,
  onChange,
}: {
  readonly motionDetected: boolean;
  readonly onChange: (motionDetected: boolean) => void;
}): JSX.Element {
  return (
    <fieldset className="workbench-pir-controls">
      <legend>Состояние датчика</legend>
      <label className="workbench-toggle-property">
        <span>
          Движение
          <small>{motionDetected ? 'Объект движется' : 'Нет движения'}</small>
        </span>
        <input
          type="checkbox"
          aria-label="Имитировать движение PIR"
          checked={motionDetected}
          onChange={(event) => onChange(event.target.checked)}
        />
      </label>
      <small>
        Включите симуляцию и отметьте движение. На линзе появится силуэт, а на выходе OUT изменится
        напряжение.
      </small>
    </fieldset>
  );
}
