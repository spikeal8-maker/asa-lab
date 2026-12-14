import { memo, useMemo, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  useCommittedWorkbenchPresentation,
  type WorkbenchInspectorController,
} from './committed-result-presentation';
import {
  INCANDESCENT_LAMP_PROFILE,
  ledForwardVoltageAtCurrent,
  ordinaryLedProfile,
  photoresistorIlluminanceLux,
  photoresistorLightSourceDistanceCm,
  photoresistorLightSourceId,
  photoresistorResistanceOhm,
  PHOTORESISTOR_PROFILE,
  resolveBrushedMotorProfileSelection,
  SEVEN_SEGMENT_COMMON_TERMINALS,
  SEVEN_SEGMENT_TERMINALS,
  spdtThrowFromState,
  type ComponentResult,
} from '@asa-lab/electronics';
import {
  CATEGORY_OPTIONS,
  selectedFamilyVariant,
  visualAsset,
  type ComponentCategory,
} from './component-catalog';
import { ComponentPreview as ProductionPreview } from './component-preview';
import { aaPackOptions, boardVariantFits } from './workbench-document';
import { PirSensorControls } from './PirSensorControls';
import { UltrasonicDistanceControls } from './UltrasonicDistanceControls';
import {
  CollapseIcon,
  DeleteIcon,
  ExpandIcon,
  ListIcon,
  SearchIcon,
  WireIcon,
} from './workbench-icons';
import { WIRE_COLOR_NAMES, WIRE_COLORS } from './workbench-model';
import {
  defaultResistanceUnit,
  RESISTANCE_UNITS,
  resistanceDisplayValue,
  resistanceValueInOhms,
  type ResistanceUnit,
} from './workbench-values';
import { SEVEN_SEGMENT_COLOUR_OPTIONS } from './production-asset-contracts';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';
import type { NativeOpticalPresentation } from './native-optical-presentation';
import {
  componentInformationProfile,
  readMetricBinding,
  type HelpSection,
} from './component-information';
import {
  formatIlluminanceLux,
  formatPhotoresistorResistance,
  photoresistorLightCondition,
} from './photoresistor-presentation';

function valueLabel(kind: string): string {
  if (kind === 'source') return 'Напряжение';
  if (kind === 'diode') return 'Прямое падение';
  if (kind === 'potentiometer') return 'Сопротивление';
  return 'Сопротивление';
}

function formatMeterResistance(resistanceOhm: number, detailed = false): string {
  const value = Math.max(0, resistanceOhm);
  if (value >= 999_500) return `${(value / 1_000_000).toFixed(detailed ? 4 : 2)} МОм`;
  if (value >= 999.5) return `${(value / 1_000).toFixed(detailed ? 3 : 2)} кОм`;
  return `${value.toFixed(detailed ? 2 : 1)} Ом`;
}

function multimeterReading(measurement: ComponentResult, detailed = false): string {
  if (measurement.meterFuseState === 'blown') return 'Предохранитель перегорел';
  if (measurement.meterExternalPowerPresent) return 'Ошибка · внешнее напряжение';
  if (measurement.meterOpenCircuit) return 'Обрыв цепи или выше 50 МОм';
  if (measurement.meterOverload) return 'Вне диапазона';
  if (measurement.measurementMode === 'dc-current') {
    return `${((measurement.measuredValue ?? measurement.current) * 1_000).toFixed(detailed ? 3 : 1)} мА`;
  }
  if (measurement.measurementMode === 'resistance') {
    return formatMeterResistance(measurement.measuredValue ?? 0, detailed);
  }
  return `${(measurement.measuredValue ?? measurement.voltageDrop).toFixed(detailed ? 6 : 3)} В`;
}

function filamentStateLabel(state: ComponentResult['filamentState']): string {
  if (state === 'warming') return 'Нагревается';
  if (state === 'lit') return 'Светит';
  if (state === 'overheated') return 'Перегревается';
  if (state === 'burned') return 'Перегорела — цепь разомкнута';
  return 'Холодная';
}

function arduinoPinRuntimeLabel(
  terminal: string,
  measurement: ComponentResult | undefined,
): string {
  const voltage = measurement?.terminalVoltages[terminal];
  if (voltage === undefined) return '';
  const ground =
    measurement?.terminalVoltages['power-gnd-1'] ??
    measurement?.terminalVoltages['power-gnd-2'] ??
    measurement?.terminalVoltages['gnd-top'] ??
    0;
  const measuredReference = Number(measurement?.terminalVoltages['power-5v']) - ground;
  const reference =
    Number.isFinite(measuredReference) && measuredReference > 0.1 ? measuredReference : 5;
  const relative = voltage - ground;
  if (/^a[0-5]$/.test(terminal)) {
    const reading = Math.round((Math.min(reference, Math.max(0, relative)) / reference) * 1023);
    return ` · АЦП ${reading}/1023`;
  }
  if (/^d(?:[0-9]|1[0-3])$/.test(terminal)) {
    return ` · ${relative >= reference * 0.5 ? 'HIGH' : 'LOW'}`;
  }
  return '';
}

const LED_COLOUR_OPTIONS = [
  { value: 'green', label: 'Зелёный' },
  { value: 'yellow', label: 'Жёлтый' },
  { value: 'orange', label: 'Оранжевый' },
  { value: 'blue', label: 'Синий' },
  { value: 'red', label: 'Красный' },
  { value: 'white', label: 'Белый' },
] as const;

function motorDirectionLabel(direction: ComponentResult['direction']): string {
  if (direction === 'clockwise') return 'По часовой стрелке';
  if (direction === 'counterclockwise') return 'Против часовой стрелки';
  return 'Остановлен';
}

function motorVoltageStateLabel(state: ComponentResult['motorVoltageState']): string {
  if (state === 'overvoltage') return 'Напряжение слишком высокое';
  if (state === 'below_range') return 'Напряжение ниже рабочего';
  return 'Рабочее напряжение';
}

function GearmotorMeasurements({
  measurement,
  gearRatio,
}: {
  readonly measurement: ComponentResult;
  readonly gearRatio: number;
}): JSX.Element {
  const windingLabel =
    measurement.windingFailureMode === 'winding_open'
      ? 'Перегорела — цепь разомкнута'
      : measurement.motorOperatingMode === 'stalled'
        ? 'Вал заблокирован'
        : 'Исправна';
  return (
    <>
      <dl
        className="workbench-measurements workbench-gearmotor-essential"
        data-profile-family="gearmotor"
      >
        <div>
          <dt>Напряжение</dt>
          <dd>{measurement.voltageDrop.toFixed(3)} В</dd>
        </div>
        <div>
          <dt>Ток</dt>
          <dd>{(measurement.current * 1_000).toFixed(2)} мА</dd>
        </div>
        <div data-testid="gearmotor-output-rpm-measurement">
          <dt>Выходной вал</dt>
          <dd>{Math.round(measurement.outputRpm ?? 0)} об/мин</dd>
        </div>
        <div>
          <dt>Направление</dt>
          <dd>{motorDirectionLabel(measurement.direction)}</dd>
        </div>
        <div>
          <dt>Режим питания</dt>
          <dd>{motorVoltageStateLabel(measurement.motorVoltageState)}</dd>
        </div>
        <div>
          <dt>Нагрузка на валу</dt>
          <dd>{((measurement.outputLoadTorqueNewtonMeter ?? 0) * 1_000).toFixed(2)} мН·м</dd>
        </div>
        <div>
          <dt>Обмотка</dt>
          <dd>{windingLabel}</dd>
        </div>
        <div>
          <dt>Температура</dt>
          <dd>{(measurement.temperatureCelsius ?? 25).toFixed(1)} °C</dd>
        </div>
      </dl>
      <details className="workbench-gearmotor-details">
        <summary>Подробные параметры</summary>
        <dl className="workbench-measurements">
          <div>
            <dt>Рабочий диапазон</dt>
            <dd>
              {(measurement.operatingVoltageMinVolt ?? 0).toFixed(0)}–
              {(measurement.operatingVoltageMaxVolt ?? 0).toFixed(0)} В
            </dd>
          </div>
          <div>
            <dt>Передаточное отношение</dt>
            <dd>1:{gearRatio.toFixed(0)}</dd>
          </div>
          <div>
            <dt>КПД редуктора</dt>
            <dd>{((measurement.transmissionEfficiency ?? 0) * 100).toFixed(0)}%</dd>
          </div>
          <div data-testid="gearmotor-motor-rpm-measurement">
            <dt>Двигатель внутри</dt>
            <dd>{Math.round(measurement.motorRpm ?? 0)} об/мин</dd>
          </div>
          <div>
            <dt>Момент двигателя</dt>
            <dd>{((measurement.electromagneticTorqueNewtonMeter ?? 0) * 1_000).toFixed(2)} мН·м</dd>
          </div>
          <div data-testid="gearmotor-output-torque-measurement">
            <dt>Момент выходного вала</dt>
            <dd>{((measurement.outputTorqueNewtonMeter ?? 0) * 1_000).toFixed(2)} мН·м</dd>
          </div>
          <div>
            <dt>Мощность на выходе</dt>
            <dd>{(measurement.outputMechanicalPowerWatt ?? 0).toFixed(3)} Вт</dd>
          </div>
          <div>
            <dt>Нагрев обмотки I²R</dt>
            <dd>{(measurement.copperLossWatt ?? 0).toFixed(3)} Вт</dd>
          </div>
          {measurement.currentUtilizationPercent !== undefined ? (
            <div>
              <dt>Нагрузка по току</dt>
              <dd>{measurement.currentUtilizationPercent.toFixed(0)}%</dd>
            </div>
          ) : null}
          {measurement.accumulatedDamagePercent !== undefined &&
          measurement.accumulatedDamagePercent > 0 ? (
            <div>
              <dt>Накопленный износ</dt>
              <dd>{measurement.accumulatedDamagePercent.toFixed(0)}%</dd>
            </div>
          ) : null}
        </dl>
      </details>
    </>
  );
}

const RGB_CHANNELS = [
  ['red', 'Красный R'],
  ['green', 'Зелёный G'],
  ['blue', 'Синий B'],
] as const;

const SEVEN_SEGMENT_IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
const idleSubscribe = () => () => {};
const noMeasurement = () => undefined;

function RgbLedMeasurements({
  measurement,
  isConnected,
}: {
  readonly measurement: ComponentResult | undefined;
  readonly isConnected: (terminal: string) => boolean;
}): JSX.Element {
  return (
    <dl
      className="workbench-measurements workbench-junction-measurements"
      data-profile-family="rgb-led"
      data-testid="rgb-led-channel-measurements"
      aria-label="Токи и яркость каналов RGB-светодиода"
    >
      {RGB_CHANNELS.map(([channel, label]) => (
        <div key={channel}>
          <dt>{label}</dt>
          <dd className={`workbench-terminal-status${isConnected(channel) ? ' connected' : ''}`}>
            {isConnected(channel) ? 'Подключён' : 'Свободен'} ·{' '}
            {(Math.abs(measurement?.branchCurrents?.[channel] ?? 0) * 1_000).toFixed(2)} мА ·{' '}
            {(measurement?.branchBrightness?.[channel] ?? 0).toFixed(0)}%
          </dd>
        </div>
      ))}
      <div>
        <dt>Общий (COM)</dt>
        <dd className={`workbench-terminal-status${isConnected('common') ? ' connected' : ''}`}>
          {isConnected('common') ? 'Подключён' : 'Свободен'}
        </dd>
      </div>
      <div>
        <dt>Общая мощность</dt>
        <dd>{(measurement?.power ?? 0).toFixed(3)} Вт</dd>
      </div>
    </dl>
  );
}

function SevenSegmentMeasurements({
  measurement: fallback,
  isConnected,
  nativePort,
  componentId,
}: {
  readonly measurement: ComponentResult | undefined;
  readonly isConnected: (terminal: string) => boolean;
  readonly nativePort: NativeOpticalPresentation | null;
  readonly componentId: string;
}): JSX.Element {
  // Only this readout follows accepted physics; proposals cannot refresh its values.
  const committedMeasurement = useSyncExternalStore(
    nativePort?.subscribe ?? idleSubscribe,
    nativePort ? () => nativePort.resultMap().get(componentId) : noMeasurement,
    noMeasurement,
  );
  const measurement = nativePort ? committedMeasurement : fallback;
  const active = SEVEN_SEGMENT_IDS.filter(
    (segment) => (measurement?.branchBrightness?.[segment] ?? 0) > 0,
  );
  return (
    <>
      <p className="workbench-junction-summary" data-testid="seven-segment-active-mask">
        <strong>Светятся:</strong>{' '}
        {active.length > 0 ? active.map((id) => id.toUpperCase()).join(', ') : 'нет'}
      </p>
      <dl
        className="workbench-measurements workbench-junction-measurements"
        data-profile-family="seven-segment"
        data-testid="seven-segment-junction-measurements"
        aria-label="Токи и яркость сегментов индикатора"
      >
        {SEVEN_SEGMENT_IDS.map((segment) => {
          const terminal = SEVEN_SEGMENT_TERMINALS[segment];
          const connected = isConnected(terminal);
          return (
            <div key={segment}>
              <dt>{segment.toUpperCase()}</dt>
              <dd className={`workbench-terminal-status${connected ? ' connected' : ''}`}>
                {connected ? 'Подключён' : 'Свободен'} ·{' '}
                {(Math.abs(measurement?.branchCurrents?.[segment] ?? 0) * 1_000).toFixed(2)} мА ·{' '}
                {(measurement?.branchBrightness?.[segment] ?? 0).toFixed(0)}%
              </dd>
            </div>
          );
        })}
        <div>
          <dt>Общий вывод</dt>
          <dd className="workbench-common-terminal-status">
            {SEVEN_SEGMENT_COMMON_TERMINALS.map((terminal, index) => (
              <span
                key={terminal}
                className={`workbench-terminal-status${isConnected(terminal) ? ' connected' : ''}`}
              >
                {index === 0 ? 'COM2' : 'COM1'} {isConnected(terminal) ? 'подключён' : 'свободен'}
              </span>
            ))}
          </dd>
        </div>
        <div>
          <dt>Общий ток сегментов</dt>
          <dd>{(Math.abs(measurement?.current ?? 0) * 1_000).toFixed(2)} мА</dd>
        </div>
      </dl>
    </>
  );
}

function projectVariantLabel(familyId: string, variantId: string, fallback: string): string {
  if (familyId === 'breadboard') {
    if (variantId === 'breadboard-small') return 'Малая — 170 точек';
    if (variantId === 'breadboard-medium') return 'Средняя — 420 точек';
    if (variantId === 'breadboard-large') return 'Большая — 882 точки';
  }
  if (familyId === 'battery-holder-aa') {
    const cells = Number(variantId.split('-').at(-1));
    if (aaPackOptions(variantId)) return cells + ' × AA';
    if (Number.isFinite(cells)) {
      return `${cells} ${cells === 1 ? 'батарея' : cells < 5 ? 'батареи' : 'батарей'} AA — ${cells * 1.5} В`;
    }
  }
  return fallback;
}

const ComponentPreview = memo(ProductionPreview);
export function WorkbenchSidebars({
  controller: c,
}: {
  controller: ElectronicsWorkbenchController;
}): JSX.Element {
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchExpanded = mobileSearchOpen || c.libraryQuery.length > 0;
  const toggleMobileSearch = (): void => {
    if (mobileSearchExpanded) {
      c.setLibraryQuery('');
      setMobileSearchOpen(false);
      return;
    }
    setMobileSearchOpen(true);
    window.requestAnimationFrame(() => mobileSearchInputRef.current?.focus());
  };
  const shelfTouches = useRef(
    new Map<number, { x: number; y: number; mode: 'pending' | 'dragging' | 'scrolling' }>(),
  );
  const shelfRoot = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = shelfRoot.current;
    const retainRecognizedDrag = (event: globalThis.TouchEvent) => {
      if (event.touches.length !== 1) return;
      const gesture = shelfTouches.current.values().next().value;
      const point = event.touches[0];
      if (!gesture || !point || gesture.mode === 'scrolling') return;
      const dx = point.clientX - gesture.x;
      const dy = point.clientY - gesture.y;
      const towardsStage = Math.hypot(dx, dy) >= 8 && dy < 0 && Math.abs(dy) >= 1.25 * Math.abs(dx);
      if ((gesture.mode === 'dragging' || towardsStage) && event.cancelable) {
        event.preventDefault();
      }
    };
    // Register before contact, only on the shelf. Horizontal scrolling stays
    // native; a recognized upward drag must not later become a browser pan
    // when the user turns diagonally towards the short landscape stage.
    root?.addEventListener('touchmove', retainRecognizedDrag, { passive: false });
    return () => root?.removeEventListener('touchmove', retainRecognizedDrag);
  }, []);
  const ignoredShelfPointers = useRef(new Set<number>());
  const cancelShelfPlacement = useRef(c.cancelFamilyPlacement);
  cancelShelfPlacement.current = c.cancelFamilyPlacement;
  useEffect(() => {
    const cancel = () => {
      for (const pointerId of shelfTouches.current.keys()) {
        ignoredShelfPointers.current.add(pointerId);
        cancelShelfPlacement.current(pointerId);
      }
      shelfTouches.current.clear();
    };
    const secondTouch = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== 'touch' || shelfTouches.current.has(event.pointerId)) return;
      if (shelfTouches.current.size === 0 && ignoredShelfPointers.current.size === 0) return;
      ignoredShelfPointers.current.add(event.pointerId);
      cancel();
    };
    const release = (event: globalThis.PointerEvent) => {
      ignoredShelfPointers.current.delete(event.pointerId);
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
    };
    const hidden = () => {
      if (document.hidden) cancel();
    };
    // A second finger may land on the stage, outside the original card.
    // Observe only; native scroll/pinch permissions remain unchanged.
    window.addEventListener('pointerdown', secondTouch, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pointerdown', secondTouch, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  return (
    <>
      <aside
        ref={shelfRoot}
        className={`workbench-library${c.libraryOpen ? '' : ' collapsed'}`}
        aria-label="Библиотека компонентов"
      >
        <button
          type="button"
          className="workbench-library-collapse"
          onClick={() => c.setLibraryOpen((value) => !value)}
          aria-label={c.libraryOpen ? 'Свернуть библиотеку' : 'Открыть библиотеку'}
        >
          {c.libraryOpen ? <ExpandIcon /> : <CollapseIcon />}
          <span className="workbench-library-handle-label">
            {c.libraryOpen ? 'Скрыть компоненты' : 'Компоненты'}
          </span>
        </button>
        {c.libraryOpen ? (
          <>
            <div className="workbench-library-heading">
              <div>
                <span>Компоненты</span>
                <select
                  value={c.category}
                  onChange={(event) => {
                    c.setLibraryQuery('');
                    c.setCategory(event.target.value as ComponentCategory);
                  }}
                  aria-label="Категория компонентов"
                >
                  {CATEGORY_OPTIONS.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                aria-label={
                  c.libraryView === 'grid' ? 'Переключить на список' : 'Переключить на сетку'
                }
                aria-pressed={c.libraryView === 'list'}
                onClick={() => c.setLibraryView(c.libraryView === 'grid' ? 'list' : 'grid')}
              >
                <ListIcon />
              </button>
            </div>
            <button
              type="button"
              className={`workbench-library-search-toggle${mobileSearchExpanded ? ' active' : ''}`}
              onClick={toggleMobileSearch}
              aria-label={mobileSearchExpanded ? 'Закрыть поиск компонентов' : 'Поиск компонентов'}
              aria-expanded={mobileSearchExpanded}
            >
              <SearchIcon />
            </button>
            <label
              className={`workbench-library-search${mobileSearchExpanded ? ' mobile-open' : ''}`}
            >
              <span className="sr-only">Поиск компонентов</span>
              <input
                ref={mobileSearchInputRef}
                value={c.libraryQuery}
                onChange={(event) => c.setLibraryQuery(event.target.value)}
                placeholder="Поиск"
              />
              <SearchIcon />
            </label>
            <div
              className={`workbench-catalog-grid${c.libraryView === 'list' ? ' list-view' : ''}`}
              data-library-view={c.libraryView}
            >
              {c.filteredCatalog.map((family) => {
                const selectedVariant = selectedFamilyVariant(family, null);
                return (
                  <article
                    key={family.familyId}
                    className={`workbench-catalog-card${family.enabled ? '' : ' disabled'}`}
                    aria-disabled={!family.enabled}
                    // Pressing a card picks the part up. It used to start the
                    // browser's own drag and hand it a picture of the catalogue
                    // thumbnail, so what followed the cursor was a snapshot of the
                    // list entry rather than the component — and it was dropped
                    // through a different code path than the one clicking uses.
                    // Now both do the same thing: the component itself follows the
                    // pointer and lands where it is put.
                    onPointerDown={(event) => {
                      if (
                        !family.enabled ||
                        event.button !== 0 ||
                        ignoredShelfPointers.current.has(event.pointerId)
                      )
                        return;
                      if (event.pointerType === 'touch') {
                        if (shelfTouches.current.size > 0) {
                          for (const [pointerId, touch] of shelfTouches.current) {
                            if (touch.mode === 'dragging') c.cancelFamilyPlacement(pointerId);
                          }
                          shelfTouches.current.clear();
                          return;
                        }
                        shelfTouches.current.set(event.pointerId, {
                          x: event.clientX,
                          y: event.clientY,
                          mode: 'pending',
                        });
                        return;
                      }
                      event.currentTarget.setPointerCapture(event.pointerId);
                      c.beginFamilyPlacement(family.familyId, {
                        pointerId: event.pointerId,
                        clientX: event.clientX,
                        clientY: event.clientY,
                      });
                      event.preventDefault();
                    }}
                    onPointerMove={(event) => {
                      if (event.pointerType !== 'touch') {
                        c.moveFamilyPlacement(event.pointerId, event.clientX, event.clientY);
                        return;
                      }
                      const touch = shelfTouches.current.get(event.pointerId);
                      if (!touch || touch.mode === 'scrolling') return;
                      const dx = event.clientX - touch.x;
                      const dy = event.clientY - touch.y;
                      const travel = Math.hypot(dx, dy);
                      if (touch.mode === 'pending' && travel >= 8) {
                        const upwardToStage = dy < 0 && Math.abs(dy) >= 1.25 * Math.abs(dx);
                        if (!upwardToStage) {
                          touch.mode = 'scrolling';
                          return;
                        }
                        touch.mode = 'dragging';
                        event.currentTarget.setPointerCapture(event.pointerId);
                        c.beginFamilyPlacement(family.familyId, {
                          pointerId: event.pointerId,
                          clientX: touch.x,
                          clientY: touch.y,
                        });
                      }
                      if (touch.mode === 'dragging') {
                        c.moveFamilyPlacement(event.pointerId, event.clientX, event.clientY);
                        event.preventDefault();
                      }
                    }}
                    onPointerUp={(event) => {
                      if (event.pointerType === 'touch') {
                        const touch = shelfTouches.current.get(event.pointerId);
                        shelfTouches.current.delete(event.pointerId);
                        if (touch?.mode === 'dragging') {
                          c.finishFamilyPlacement(event.pointerId, event.clientX, event.clientY);
                        } else if (
                          touch?.mode === 'pending' &&
                          Math.hypot(event.clientX - touch.x, event.clientY - touch.y) < 10
                        ) {
                          c.selectFamilyByTouch(family.familyId);
                        }
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                        return;
                      }
                      c.finishFamilyPlacement(event.pointerId, event.clientX, event.clientY);
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                        event.currentTarget.releasePointerCapture(event.pointerId);
                      }
                    }}
                    onPointerCancel={(event) => {
                      const touch = shelfTouches.current.get(event.pointerId);
                      shelfTouches.current.delete(event.pointerId);
                      if (touch?.mode === 'dragging' || event.pointerType !== 'touch') {
                        c.cancelFamilyPlacement(event.pointerId);
                      }
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                        event.currentTarget.releasePointerCapture(event.pointerId);
                      }
                    }}
                    onLostPointerCapture={(event) => {
                      // Native touch initially captures the child button. Its loss
                      // bubbles when the card takes capture; that transfer is not
                      // a cancellation of the card's active placement.
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) return;
                      const touch = shelfTouches.current.get(event.pointerId);
                      if (touch?.mode === 'dragging') {
                        shelfTouches.current.delete(event.pointerId);
                        c.cancelFamilyPlacement(event.pointerId);
                      }
                    }}
                    data-family-id={family.familyId}
                    data-catalog-tier={family.catalogTier}
                    data-selected-variant={selectedVariant.variantId}
                  >
                    {family.enabled &&
                    family.simulationStatus === 'not_yet_supported' &&
                    selectedVariant.entry.blockReason ? (
                      <span
                        className="workbench-catalog-model-warning"
                        role="img"
                        aria-label="Математическая модель ещё не готова"
                        title="Можно размещать и соединять. Математическая модель ещё не готова."
                      >
                        !
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="workbench-catalog-add"
                      disabled={!family.enabled}
                      // The card's pointerdown already picked the part up; this
                      // stays so the catalogue is reachable from the keyboard,
                      // where there is no pointer to press.
                      onClick={(event) => {
                        if (event.detail !== 0) return;
                        c.beginFamilyPlacement(family.familyId);
                      }}
                      title={
                        family.enabled
                          ? `Добавить: ${family.familyLabel}`
                          : (family.blockReason ?? 'Недоступно')
                      }
                      aria-label={family.familyLabel}
                    >
                      <span className="workbench-catalog-art">
                        <ComponentPreview
                          preview={selectedVariant.entry.preview}
                          asset={visualAsset(selectedVariant.entry)}
                          entry={selectedVariant.entry}
                        />
                      </span>
                      <span className="workbench-catalog-copy">
                        <span className="workbench-catalog-name">{family.familyLabel}</span>
                        {c.libraryView === 'list' ? (
                          <small>{selectedVariant.entry.description}</small>
                        ) : null}
                      </span>
                      {c.libraryView === 'list' ? (
                        <span className="workbench-catalog-chevron" aria-hidden="true">
                          ›
                        </span>
                      ) : null}
                    </button>
                  </article>
                );
              })}
              {c.filteredCatalog.length === 0 ? (
                <p className="workbench-catalog-empty">Компоненты не найдены.</p>
              ) : null}
            </div>
          </>
        ) : null}
      </aside>

      <WorkbenchInspector controller={c} />
    </>
  );
}

function InspectorDiagnostics({
  controller,
  stateOpen,
  onClick,
}: {
  controller: WorkbenchInspectorController;
  stateOpen: boolean;
  onClick?: () => void;
}) {
  const id = onClick || stateOpen ? controller.selectedComponent?.id : undefined;
  const c = useCommittedWorkbenchPresentation(controller, (projection) =>
    id ? JSON.stringify(projection.diagnosticsByComponent.get(id) ?? []) : '',
  );
  const selectedDiagnostics = c.selectedComponent
    ? (c.diagnosticsByComponent.get(c.selectedComponent.id) ?? [])
    : [];
  const selectedDiagnosticSeverity = selectedDiagnostics.some(
    (diagnostic) => diagnostic.severity === 'error',
  )
    ? 'error'
    : selectedDiagnostics.some((diagnostic) => diagnostic.severity === 'warning')
      ? 'warning'
      : undefined;
  if (onClick)
    return (
      <button
        type="button"
        className="workbench-inspector-help"
        onClick={onClick}
        aria-label={`Техническое состояние ${
          c.selectedFamily?.familyLabel ?? c.selectedEntry?.label ?? 'компонента'
        }`}
        aria-expanded={stateOpen}
        data-diagnostic-severity={selectedDiagnosticSeverity}
      >
        i
      </button>
    );
  return stateOpen && selectedDiagnostics.length > 0 ? (
    <div className="workbench-component-diagnostics" data-testid="component-diagnostics">
      <strong>Диагностика схемы</strong>
      {selectedDiagnostics.map((diagnostic) => (
        <div key={`${diagnostic.code}:${diagnostic.message}`}>
          <span data-severity={diagnostic.severity}>{diagnostic.message}</span>
          {diagnostic.suggestedAction ? <small>{diagnostic.suggestedAction}</small> : null}
        </div>
      ))}
    </div>
  ) : null;
}

export function WorkbenchInspector({
  controller,
}: {
  controller: WorkbenchInspectorController;
}): JSX.Element {
  // The display's readout and diagnostics subscribe independently below.
  const c = useCommittedWorkbenchPresentation(
    controller,
    controller.selectedEntry?.key === 'seven-segment-display' ? () => '' : undefined,
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const [stateOpen, setStateOpen] = useState(false);
  const [mobilePropertiesOpen, setMobilePropertiesOpen] = useState(false);
  const propertiesId = useId();
  // Reserve only the measured sheet height. Short variant pickers should
  // leave as much of the circuit visible as possible.
  useEffect(() => {
    const panel = propertiesDisclosureRef.current?.parentElement;
    const host = panel?.closest<HTMLElement>('.workbench-main');
    if (!panel || !host || !mobilePropertiesOpen || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      host.style.setProperty('--wb-sheet-height', panel.offsetHeight + 'px');
    });
    observer.observe(panel);
    return () => {
      observer.disconnect();
      host.style.removeProperty('--wb-sheet-height');
    };
  }, [mobilePropertiesOpen, c.selectedComponent?.id]);
  const propertiesDisclosureRef = useRef<HTMLButtonElement>(null);
  const [helpSections, setHelpSections] = useState<readonly HelpSection[] | null>(null);
  const measurement = c.selectedComponent
    ? c.resultByComponent.get(c.selectedComponent.id)
    : undefined;
  const boardChoices = useMemo(() => {
    const board = controller.selectedComponent;
    const doc = controller.document;
    if (!doc || board?.kind !== 'breadboard') return null;
    return new Set(
      controller.selectedFamily?.variants
        .filter((v) => !boardVariantFits(doc, board.id, v.variantId))
        .map((v) => v.variantId),
    );
  }, [controller.document, controller.selectedComponent, controller.selectedFamily]);
  const selectedIsArduino = c.selectedEntry?.key === 'arduino-uno';
  const selectedIsL298n = c.selectedEntry?.key === 'l298n-motor-driver';
  const holder = c.selectedComponent;
  const packs = aaPackOptions(holder?.componentTypeId);
  const cells =
    holder && packs
      ? packs.find(
          (pack) =>
            pack.value === holder.value &&
            Math.abs(
              pack.resistance -
                Number(holder.stateProperties?.internalResistanceOhm ?? packs[1]!.resistance),
            ) < 1e-9,
        )
      : null;
  const driverRail = (pin: '+5V' | '+12V') =>
    Number(measurement?.terminalVoltages[pin]) - Number(measurement?.terminalVoltages.GND);
  const railLabel = (pin: '+5V' | '+12V') => {
    const voltage = driverRail(pin);
    if (!Number.isFinite(voltage)) return '—';
    if (pin === '+5V' && voltage < 4.5 && voltage >= 4.495) return '< 4,50 В';
    return voltage.toFixed(2).replace('.', ',') + ' В';
  };
  const selectedIsPotentiometer = c.selectedComponent?.kind === 'potentiometer';
  const selectedIsAdjustableSource = c.selectedEntry?.key === 'regulated-power-supply';
  const selectedIsDcMotor = c.selectedEntry?.key === 'dc-motor';
  const selectedIsGearmotor = c.selectedEntry?.key === 'gearmotor';
  const selectedIsVibrationMotor = c.selectedEntry?.key === 'vibration-motor';
  const selectedIsLamp = c.selectedEntry?.key === 'incandescent-lamp';
  const selectedIsRgbLed = c.selectedEntry?.key === 'rgb-led';
  const selectedIsSevenSegment = c.selectedEntry?.key === 'seven-segment-display';
  const selectedIsMultimeter = c.selectedEntry?.key === 'multimeter';
  const selectedIsSignalGenerator = c.selectedEntry?.key === 'signal-generator';
  const selectedIsOscilloscope = c.selectedEntry?.key === 'oscilloscope';
  const selectedIsPiezo = c.selectedComponent?.kind === 'piezo';
  const selectedPiezoMode = selectedIsPiezo
    ? String(c.selectedComponent?.stateProperties?.['piezoMode'] ?? 'passive')
    : 'passive';
  const selectedMotorProfile =
    c.selectedComponent && (selectedIsDcMotor || selectedIsGearmotor || selectedIsVibrationMotor)
      ? resolveBrushedMotorProfileSelection(c.selectedComponent)
      : null;
  const selectedLedColour =
    c.selectedComponent?.kind === 'led'
      ? String(c.selectedComponent.stateProperties?.['ledColour'] ?? 'red')
      : null;
  const selectedLedProfile = selectedLedColour ? ordinaryLedProfile(selectedLedColour) : null;
  const selectedLedColourLabel =
    LED_COLOUR_OPTIONS.find((option) => option.value === selectedLedColour)?.label ??
    selectedLedColour;
  const selectedPhotoresistor =
    c.selectedComponent?.kind === 'photoresistor'
      ? {
          lux: measurement?.illuminanceLux ?? photoresistorIlluminanceLux(c.selectedComponent),
          resistanceOhm:
            measurement?.effectiveResistanceOhm ?? photoresistorResistanceOhm(c.selectedComponent),
          lampId: photoresistorLightSourceId(c.selectedComponent),
          distanceCm: photoresistorLightSourceDistanceCm(c.selectedComponent),
        }
      : null;
  const photoresistorLamps = selectedPhotoresistor
    ? (c.document?.components.filter((component) => component.kind === 'lamp') ?? [])
    : [];
  const photoresistorLampId = photoresistorLamps.find(
    (lamp) => lamp.id === selectedPhotoresistor?.lampId,
  )?.id;
  const selectedSupplyVoltageSetpoint = selectedIsAdjustableSource
    ? Number(
        c.selectedComponent?.stateProperties?.['voltageSetpointVolt'] ??
          c.selectedComponent?.value ??
          5,
      )
    : 0;
  const selectedSupplyCurrentLimit = selectedIsAdjustableSource
    ? Number(c.selectedComponent?.stateProperties?.['currentLimitAmp'] ?? 1)
    : 0;
  const selectedSupplyOutputEnabled = selectedIsAdjustableSource
    ? typeof c.selectedComponent?.stateProperties?.['outputEnabled'] === 'boolean'
      ? c.selectedComponent.stateProperties['outputEnabled']
      : c.selectedComponent?.state === true
    : false;
  const selectedGeneratorWaveform = selectedIsSignalGenerator
    ? String(c.selectedComponent?.stateProperties?.['waveform'] ?? 'sine')
    : 'sine';
  const selectedGeneratorFrequencyHz = selectedIsSignalGenerator
    ? Number(
        c.selectedComponent?.stateProperties?.['frequencyHz'] ??
          c.selectedComponent?.value ??
          1_000,
      )
    : 1_000;
  const selectedGeneratorAmplitudeVpp = selectedIsSignalGenerator
    ? Number(c.selectedComponent?.stateProperties?.['amplitudeVpp'] ?? 5)
    : 5;
  const selectedGeneratorOffsetVolt = selectedIsSignalGenerator
    ? Number(c.selectedComponent?.stateProperties?.['dcOffsetVolt'] ?? 0)
    : 0;
  const generatorOutputProperty = c.selectedComponent?.stateProperties?.['outputEnabled'];
  const selectedGeneratorOutputEnabled = selectedIsSignalGenerator
    ? typeof generatorOutputProperty === 'boolean'
      ? generatorOutputProperty
      : c.selectedComponent?.state === true
    : false;
  const scopeDisplayProperty = c.selectedComponent?.stateProperties?.['displayEnabled'];
  const selectedScopeDisplayEnabled = selectedIsOscilloscope
    ? typeof scopeDisplayProperty === 'boolean'
      ? scopeDisplayProperty
      : c.selectedComponent?.state !== false
    : true;
  const selectedScopeVoltsPerDivision = selectedIsOscilloscope
    ? Number(c.selectedComponent?.stateProperties?.['voltsPerDivision'] ?? 1)
    : 1;
  const selectedScopeTimePerDivisionMs = selectedIsOscilloscope
    ? Number(c.selectedComponent?.stateProperties?.['timePerDivisionMs'] ?? 1)
    : 1;
  const selectedScopeTriggerLevelVolt = selectedIsOscilloscope
    ? Number(c.selectedComponent?.stateProperties?.['triggerLevelVolt'] ?? 0)
    : 0;
  useEffect(() => {
    setHelpSections(null);
    setMobilePropertiesOpen(
      Boolean(
        c.selectedComponent &&
        !(
          c.simulationRunning &&
          (c.selectedComponent.kind === 'button' || c.selectedComponent.kind === 'switch')
        ) &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 980px) and (pointer: coarse)').matches,
      ),
    );
    propertiesDisclosureRef.current?.parentElement?.scrollTo?.(0, 0);
  }, [c.selectedComponent?.id]);
  useEffect(() => {
    if (!helpOpen || !c.selectedComponent || !c.selectedEntry) return;
    let active = true;
    setHelpSections(null);
    void import('./component-help-content').then(({ componentHelpSections }) => {
      if (active) {
        setHelpSections(
          componentHelpSections(
            c.selectedComponent!.kind,
            c.selectedEntry!.description,
            c.selectedEntry!.key,
            selectedLedColour ? { ledColour: selectedLedColour } : undefined,
          ),
        );
      }
    });
    return () => {
      active = false;
    };
  }, [c.selectedComponent, c.selectedEntry, helpOpen, selectedLedColour]);
  const informationProfile =
    c.selectedComponent && c.selectedFamily
      ? componentInformationProfile(c.selectedFamily.familyId, c.selectedComponent.kind)
      : null;
  const technicalMetrics =
    informationProfile && measurement
      ? informationProfile.technicalMetrics.flatMap((metric) => {
          const value = readMetricBinding(metric.metricBindingId, measurement);
          return value === null ? [] : [{ ...metric, value }];
        })
      : [];
  const resistanceComponent =
    c.selectedComponent && ['resistor', 'potentiometer'].includes(c.selectedComponent.kind)
      ? c.selectedComponent
      : null;
  const storedResistanceUnit = resistanceComponent?.stateProperties?.['resistanceUnit'];
  const resistanceUnit =
    typeof storedResistanceUnit === 'string' &&
    RESISTANCE_UNITS.some((candidate) => candidate.id === storedResistanceUnit)
      ? (storedResistanceUnit as ResistanceUnit)
      : defaultResistanceUnit(resistanceComponent?.value ?? 0);
  const transistorType = (() => {
    if (c.selectedComponent?.kind !== 'transistor') return null;
    const raw = String(c.selectedComponent.stateProperties?.['transistorType'] ?? '');
    if (raw === 'pnp' || raw === 'fet' || raw === 'npn') return raw;
    const typeId = String(
      c.selectedComponent.variantId ?? c.selectedComponent.componentTypeId ?? '',
    );
    if (typeId.includes('pnp')) return 'pnp';
    if (typeId.includes('fet')) return 'fet';
    return 'npn';
  })();
  const transistorOverloaded =
    measurement?.stressState === 'overcurrent' || measurement?.stressState === 'burned';
  const transistorStateLabel = transistorOverloaded
    ? 'Перегрузка — возможен перегрев'
    : measurement?.stressState === 'warning'
      ? 'Повышенная нагрузка'
      : measurement?.operatingRegion === 'saturation'
        ? 'Полностью открыт как ключ'
        : measurement?.operatingRegion === 'active'
          ? 'Регулирует ток'
          : measurement?.operatingRegion === 'ohmic'
            ? 'Открыт — проводит ток'
            : 'Закрыт — ток нагрузки не проходит';
  const transistorStateExplanation = transistorOverloaded
    ? (measurement?.baseCurrent ?? 0) > (measurement?.collectorCurrent ?? 0)
      ? 'Ток базы слишком большой. Добавьте ограничивающий резистор в цепь базы.'
      : 'Ток нагрузки или нагрев выше безопасного предела.'
    : measurement?.operatingRegion === 'saturation'
      ? 'Транзистор работает как замкнутый электронный выключатель.'
      : measurement?.operatingRegion === 'active'
        ? 'Небольшой ток базы управляет током нагрузки.'
        : measurement?.operatingRegion === 'ohmic'
          ? 'Канал открыт и проводит ток между стоком и истоком.'
          : 'Управляющего напряжения недостаточно для открытия.';
  return (
    <>
      {c.selection && c.selection.kind !== 'annotation' ? (
        <aside
          className={`workbench-inspector${c.selectedWire ? ' wire-selected' : ''}${
            c.selectedComponent ? ' component-selected' : ''
          }${
            selectedIsPotentiometer ? ' is-potentiometer' : ''
          }${c.libraryOpen ? '' : ' library-hidden'}`}
          data-mobile-properties-open={mobilePropertiesOpen}
          onKeyDown={(event) => {
            const disclosure = propertiesDisclosureRef.current;
            if (
              event.key !== 'Escape' ||
              !mobilePropertiesOpen ||
              !disclosure ||
              window.getComputedStyle(disclosure).display === 'none'
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            setMobilePropertiesOpen(false);
            disclosure.focus();
          }}
          aria-label={c.selectedWire ? 'Параметры выбранного провода' : 'Параметры выделения'}
        >
          {c.selectedComponent ? (
            <button
              type="button"
              ref={propertiesDisclosureRef}
              className="workbench-properties-disclosure"
              aria-label={
                mobilePropertiesOpen
                  ? 'Свернуть параметры компонента'
                  : 'Открыть параметры компонента'
              }
              aria-expanded={mobilePropertiesOpen}
              aria-controls={propertiesId}
              onClick={() => setMobilePropertiesOpen((open) => !open)}
            >
              <span>
                {mobilePropertiesOpen
                  ? (c.selectedComponent.name ?? c.selectedEntry?.label ?? 'Свойства')
                  : 'Свойства · ' +
                    (c.selectedComponent?.name ?? c.selectedEntry?.label ?? 'деталь')}
              </span>
              {mobilePropertiesOpen ? <CollapseIcon /> : <ExpandIcon />}
            </button>
          ) : null}
          {c.selectedWire ? null : (
            <div className="workbench-inspector-heading">
              <div>
                <span>
                  {c.selection.kind === 'wire'
                    ? 'Провод'
                    : c.selection.ids.length > 1
                      ? `Выбрано: ${c.selection.ids.length}`
                      : (c.selectedFamily?.familyLabel ?? c.selectedEntry?.label ?? 'Компонент')}
                </span>
              </div>
              {c.selectedComponent ? (
                <div className="workbench-inspector-information-actions">
                  <InspectorDiagnostics
                    controller={controller}
                    stateOpen={stateOpen}
                    onClick={() => {
                      setStateOpen((value) => !value);
                      setHelpOpen(false);
                    }}
                  />
                  <button
                    type="button"
                    className="workbench-inspector-help"
                    onClick={() => {
                      setHelpOpen((value) => !value);
                      setStateOpen(false);
                    }}
                    aria-label={`Справка о компоненте ${
                      c.selectedFamily?.familyLabel ?? c.selectedEntry?.label ?? 'компонента'
                    }`}
                    aria-expanded={helpOpen}
                    data-active={helpOpen}
                  >
                    ?
                  </button>
                </div>
              ) : null}
            </div>
          )}

          {helpOpen && c.selectedComponent && c.selectedEntry ? (
            <div className="workbench-inspector-help-popover" role="region" aria-label="Справка">
              {helpSections ? (
                helpSections.map((section) => (
                  <section key={section.id}>
                    <strong>{section.title}</strong>
                    <p>{section.text}</p>
                  </section>
                ))
              ) : (
                <p>Загрузка справки…</p>
              )}
            </div>
          ) : null}

          {c.selectedComponent &&
          c.selectedEntry &&
          c.selection.kind === 'component' &&
          c.selection.ids.length === 1 ? (
            <div
              id={propertiesId}
              className="workbench-inspector-body"
              data-testid="component-compact-properties"
            >
              {c.selectedComponent.componentTypeId === 'pir-sensor' ? (
                <PirSensorControls
                  motionDetected={c.selectedComponent.stateProperties?.['motionDetected'] === true}
                  onChange={(motionDetected) => c.setSelectedProperties({ motionDetected })}
                />
              ) : null}
              {c.selectedFamily &&
              c.selectedFamily.variants.length > 1 &&
              (!selectedIsPotentiometer || stateOpen) ? (
                <label>
                  <span>Вариант</span>
                  <select
                    aria-label={`Вариант ${c.selectedFamily.familyLabel} в проекте`}
                    disabled={c.simulationRunning}
                    title={
                      c.simulationRunning ? 'Остановите симуляцию для замены детали' : undefined
                    }
                    value={c.selectedComponent.variantId ?? c.selectedEntry.key}
                    onChange={(event) => c.setSelectedVariant(event.target.value)}
                  >
                    {c.selectedFamily.variants.map((variant) => (
                      <option
                        key={variant.variantId}
                        value={variant.variantId}
                        disabled={!variant.enabled || boardChoices?.has(variant.variantId)}
                      >
                        {projectVariantLabel(
                          c.selectedFamily?.familyId ?? '',
                          variant.variantId,
                          variant.variantLabel,
                        )}
                        {boardChoices?.has(variant.variantId) ? ' · нет нужных контактов' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label>
                <span>Имя</span>
                <input
                  type="text"
                  maxLength={120}
                  value={c.selectedComponent.name ?? c.selectedEntry.label}
                  onChange={(event) => c.updateSelectedName(event.target.value)}
                />
              </label>
              {packs && holder ? (
                <label>
                  <span>Батарейки</span>
                  <select
                    aria-label={
                      'Батарейки в отсеке ' + holder.componentTypeId?.split('-').at(-1) + ' × AA'
                    }
                    value={cells?.id ?? ''}
                    disabled={c.simulationRunning}
                    onChange={(event) =>
                      c.setSelectedProperties({ aaPackPreset: event.target.value })
                    }
                  >
                    {!cells ? (
                      <option value="" disabled>
                        Свои параметры
                      </option>
                    ) : null}
                    {packs.map((pack) => (
                      <option key={pack.id} value={pack.id}>
                        {pack.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {cells ? (
                <p className="workbench-component-note">
                  Без нагрузки {cells.value.toLocaleString('ru-RU')} В. Сопротивление отсека{' '}
                  {cells.resistance.toLocaleString('ru-RU')} Ом.
                </p>
              ) : null}
              {selectedIsL298n ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls workbench-l298n-jumpers"
                  data-testid="l298n-jumper-controls"
                  disabled={c.simulationRunning}
                >
                  <legend>Перемычки L298N</legend>
                  {(
                    [
                      ['enaJumperInstalled', 'ENA — разрешение канала A'],
                      ['enbJumperInstalled', 'ENB — разрешение канала B'],
                      ['regulatorJumperInstalled', '5V_EN — внутренние 5 В'],
                    ] as const
                  ).map(([property, caption]) => (
                    <label key={property} className="workbench-toggle-property">
                      <span>{caption}</span>
                      <input
                        type="checkbox"
                        data-testid={'l298n-jumper-' + property}
                        checked={c.selectedComponent?.stateProperties?.[property] !== false}
                        onChange={(event) =>
                          c.setSelectedL298nJumper(property, event.target.checked)
                        }
                      />
                    </label>
                  ))}
                  <p className="workbench-component-note">
                    Для внешнего ШИМ снимите ENA или ENB. Чтобы вернуть перемычку, сначала
                    отсоедините провод.
                  </p>
                  <p className="workbench-component-note">
                    При питании от одного отсека 4 × AA выберите свежие батарейки и оставьте 5V_EN.
                    Логике нужно не менее 4,5 В при пуске.
                  </p>
                  {c.simulationRunning && measurement ? (
                    <p className="workbench-component-note" data-testid="l298n-supply-status">
                      VS {railLabel('+12V')} · Логика {railLabel('+5V')}
                      {measurement.lit !== true && ' · Недостаточно питания для запуска'}
                    </p>
                  ) : null}
                </fieldset>
              ) : null}
              {selectedIsPiezo ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls workbench-piezo-controls"
                  data-testid="piezo-primary-controls"
                >
                  <legend>Звук</legend>
                  <label>
                    <span>Режим</span>
                    <select
                      aria-label="Режим пьезоэлемента"
                      value={selectedPiezoMode}
                      onChange={(event) =>
                        c.setSelectedProperties(
                          { piezoMode: event.target.value },
                          event.target.value === 'active'
                            ? 'Активный пьезоэлемент: звук от постоянного питания.'
                            : 'Пассивный пьезоэлемент: частота задаётся сигналом.',
                        )
                      }
                    >
                      <option value="passive">Пассивный</option>
                      <option value="active">Активный</option>
                    </select>
                  </label>
                </fieldset>
              ) : null}
              {selectedIsMultimeter ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls workbench-multimeter-controls"
                  data-testid="multimeter-primary-controls"
                >
                  <legend>Мультиметр</legend>
                  <label>
                    <span>Режим</span>
                    <select
                      aria-label="Режим мультиметра"
                      value={String(
                        c.selectedComponent.stateProperties?.['measurementMode'] ?? 'dc-voltage',
                      )}
                      onChange={(event) =>
                        c.setSelectedProperties({ measurementMode: event.target.value })
                      }
                    >
                      <option value="dc-voltage">Напряжение DC</option>
                      <option value="dc-current">Ток DC</option>
                      <option value="resistance">Сопротивление</option>
                    </select>
                  </label>
                  <div className="workbench-multimeter-compact-reading">
                    <span>Показание</span>
                    <strong data-testid="multimeter-panel-reading">
                      {c.simulationRunning && measurement?.measurementMode
                        ? multimeterReading(measurement)
                        : 'Запустите моделирование'}
                    </strong>
                  </div>
                  <p className="workbench-component-note">
                    {c.selectedComponent.stateProperties?.['measurementMode'] === 'dc-current'
                      ? 'Подключите прибор последовательно с нагрузкой.'
                      : c.selectedComponent.stateProperties?.['measurementMode'] === 'resistance'
                        ? 'Отключите питание и подключите прибор параллельно компоненту.'
                        : 'Подключите прибор параллельно измеряемому участку.'}
                  </p>
                </fieldset>
              ) : null}
              {selectedIsAdjustableSource ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls workbench-regulated-supply-controls"
                  data-testid="regulated-power-supply-primary-controls"
                >
                  <legend>Лабораторный источник</legend>
                  <label className="workbench-toggle-property">
                    <span>Выход</span>
                    <input
                      aria-label="Включить выход лабораторного источника"
                      type="checkbox"
                      checked={selectedSupplyOutputEnabled}
                      onChange={(event) =>
                        c.setRegulatedPowerSupplyControls(c.selectedComponent!.id, {
                          outputEnabled: event.target.checked,
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Напряжение, В</span>
                    <input
                      aria-label="Уставка напряжения лабораторного источника"
                      type="number"
                      min="0"
                      max="30"
                      step="0.1"
                      value={selectedSupplyVoltageSetpoint}
                      onChange={(event) =>
                        c.setRegulatedPowerSupplyControls(c.selectedComponent!.id, {
                          voltageSetpointVolt: event.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Предел тока, А</span>
                    <input
                      aria-label="Ограничение тока лабораторного источника"
                      type="number"
                      min="0"
                      max="5"
                      step="0.01"
                      value={selectedSupplyCurrentLimit}
                      onChange={(event) =>
                        c.setRegulatedPowerSupplyControls(c.selectedComponent!.id, {
                          currentLimitAmp: event.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                  <div className="workbench-regulated-supply-summary">
                    <span>Сейчас</span>
                    <strong data-testid="regulated-power-supply-panel-reading">
                      {!c.simulationRunning
                        ? 'Моделирование остановлено'
                        : !selectedSupplyOutputEnabled || measurement?.regulationMode === 'off'
                          ? 'Выход выключен'
                          : `${measurement?.regulationMode === 'cc' ? 'CC' : 'CV'} · ${(measurement?.voltageDrop ?? 0).toFixed(2)} В · ${Math.abs(measurement?.current ?? 0).toFixed(3)} А`}
                    </strong>
                  </div>
                </fieldset>
              ) : null}
              {selectedIsSignalGenerator ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls workbench-signal-generator-controls"
                  data-testid="signal-generator-primary-controls"
                >
                  <legend>Генератор сигналов</legend>
                  <label className="workbench-toggle-property">
                    <span>Выход</span>
                    <input
                      aria-label="Включить выход генератора"
                      type="checkbox"
                      checked={selectedGeneratorOutputEnabled}
                      onChange={(event) =>
                        c.setSignalGeneratorControls(c.selectedComponent!.id, {
                          outputEnabled: event.target.checked,
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Форма</span>
                    <select
                      aria-label="Форма сигнала"
                      value={selectedGeneratorWaveform}
                      onChange={(event) =>
                        c.setSignalGeneratorControls(c.selectedComponent!.id, {
                          waveform: event.target.value as 'sine' | 'square' | 'triangle',
                        })
                      }
                    >
                      <option value="sine">Синус</option>
                      <option value="square">Меандр</option>
                      <option value="triangle">Треугольник</option>
                    </select>
                  </label>
                  <label>
                    <span>Частота, Гц</span>
                    <input
                      aria-label="Частота генератора"
                      type="number"
                      min="1"
                      max="1000000"
                      step="1"
                      value={selectedGeneratorFrequencyHz}
                      onChange={(event) =>
                        c.setSignalGeneratorControls(c.selectedComponent!.id, {
                          frequencyHz: event.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Амплитуда, Vpp</span>
                    <input
                      aria-label="Амплитуда генератора пик-пик"
                      type="number"
                      min="0"
                      max="10"
                      step="0.1"
                      value={selectedGeneratorAmplitudeVpp}
                      onChange={(event) =>
                        c.setSignalGeneratorControls(c.selectedComponent!.id, {
                          amplitudeVpp: event.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Смещение, В</span>
                    <input
                      aria-label="Постоянное смещение генератора"
                      type="number"
                      min="-5"
                      max="5"
                      step="0.1"
                      value={selectedGeneratorOffsetVolt}
                      onChange={(event) =>
                        c.setSignalGeneratorControls(c.selectedComponent!.id, {
                          dcOffsetVolt: event.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                  <div className="workbench-regulated-supply-summary">
                    <span>Сейчас</span>
                    <strong data-testid="signal-generator-panel-reading">
                      {!c.simulationRunning
                        ? 'Моделирование остановлено'
                        : !selectedGeneratorOutputEnabled
                          ? 'Выход выключен'
                          : `${selectedGeneratorFrequencyHz.toLocaleString('ru-RU')} Гц · ${selectedGeneratorAmplitudeVpp.toFixed(2)} Vpp`}
                    </strong>
                  </div>
                </fieldset>
              ) : null}
              {selectedIsOscilloscope ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls workbench-oscilloscope-controls"
                  data-testid="oscilloscope-primary-controls"
                >
                  <legend>Осциллограф</legend>
                  <label className="workbench-toggle-property">
                    <span>Экран</span>
                    <input
                      aria-label="Включить экран осциллографа"
                      type="checkbox"
                      checked={selectedScopeDisplayEnabled}
                      onChange={(event) =>
                        c.setSelectedProperties({ displayEnabled: event.target.checked })
                      }
                    />
                  </label>
                  <label>
                    <span>В/дел</span>
                    <input
                      aria-label="Масштаб осциллографа по напряжению"
                      type="number"
                      min="0.01"
                      max="100"
                      step="0.1"
                      value={selectedScopeVoltsPerDivision}
                      onChange={(event) =>
                        c.setSelectedProperties({ voltsPerDivision: event.target.valueAsNumber })
                      }
                    />
                  </label>
                  <label>
                    <span>мс/дел</span>
                    <input
                      aria-label="Масштаб осциллографа по времени"
                      type="number"
                      min="0.001"
                      max="10000"
                      step="0.1"
                      value={selectedScopeTimePerDivisionMs}
                      onChange={(event) =>
                        c.setSelectedProperties({ timePerDivisionMs: event.target.valueAsNumber })
                      }
                    />
                  </label>
                  <label>
                    <span>Триггер, В</span>
                    <input
                      aria-label="Уровень синхронизации осциллографа"
                      type="number"
                      min="-100"
                      max="100"
                      step="0.1"
                      value={selectedScopeTriggerLevelVolt}
                      onChange={(event) =>
                        c.setSelectedProperties({ triggerLevelVolt: event.target.valueAsNumber })
                      }
                    />
                  </label>
                  <div className="workbench-regulated-supply-summary">
                    <span>Вход</span>
                    <strong data-testid="oscilloscope-panel-reading">
                      {!c.simulationRunning
                        ? 'Моделирование остановлено'
                        : `${(measurement?.oscilloscopeInputVoltageVolt ?? 0).toFixed(3)} В${measurement?.oscilloscopeFrequencyHz ? ` · ${measurement.oscilloscopeFrequencyHz.toLocaleString('ru-RU')} Гц` : ''}`}
                    </strong>
                  </div>
                </fieldset>
              ) : null}
              {selectedIsArduino && stateOpen ? (
                <div className="workbench-arduino-summary" data-testid="arduino-compact-summary">
                  <div>
                    <strong>
                      {c.simulationRunning ? 'Моделирование выполняется' : 'Плата готова'}
                    </strong>
                    <span>Питание: 5,0 В · 3,3 В · GND</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => c.resetArduinoRuntime(c.selectedComponent!.id)}
                    disabled={!c.simulationRunning}
                  >
                    Reset
                  </button>
                  <small>Подробные выводы показаны в техническом состоянии.</small>
                </div>
              ) : null}
              {c.selectedEntry.key === 'electrolytic-capacitor' ||
              ['resistor', 'potentiometer'].includes(c.selectedComponent.kind) ||
              (c.selectedComponent.kind === 'diode' &&
                !c.selectedComponent.componentTypeId &&
                stateOpen) ? (
                <label>
                  <span>
                    {c.selectedEntry.key === 'electrolytic-capacitor'
                      ? 'Ёмкость'
                      : valueLabel(c.selectedComponent.kind)}
                  </span>
                  <div className="workbench-value-field">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={
                        resistanceComponent
                          ? resistanceDisplayValue(c.selectedComponent.value, resistanceUnit)
                          : c.selectedComponent.value
                      }
                      onChange={(event) => {
                        const displayValue = event.target.valueAsNumber;
                        if (!Number.isFinite(displayValue)) return;
                        if (resistanceComponent) {
                          c.updateSelectedResistanceValue(
                            resistanceValueInOhms(displayValue, resistanceUnit),
                            resistanceUnit,
                          );
                        } else {
                          c.updateSelectedValue(displayValue);
                        }
                      }}
                    />
                    {resistanceComponent ? (
                      <select
                        className="workbench-unit-select"
                        aria-label="Единица сопротивления"
                        value={resistanceUnit}
                        onChange={(event) =>
                          c.setSelectedProperties({ resistanceUnit: event.target.value })
                        }
                      >
                        {RESISTANCE_UNITS.map((unit) => (
                          <option key={unit.id} value={unit.id}>
                            {unit.id}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span>{c.selectedEntry.unit}</span>
                    )}
                  </div>
                </label>
              ) : null}
              {c.selectedEntry.key === 'electrolytic-capacitor' && stateOpen ? (
                <label>
                  <span>Допустимое напряжение</span>
                  <div className="workbench-value-field">
                    <input
                      aria-label="Допустимое напряжение конденсатора"
                      type="number"
                      min="1"
                      max="1000"
                      step="1"
                      value={Number(
                        c.selectedComponent.stateProperties?.['voltageRatingVolt'] ?? 25,
                      )}
                      onChange={(event) =>
                        c.setSelectedProperties(
                          { voltageRatingVolt: Number(event.target.value) },
                          'Допустимое напряжение конденсатора изменено.',
                        )
                      }
                    />
                    <span>В</span>
                  </div>
                </label>
              ) : null}
              {c.selectedEntry.key === 'resistor-axial' && stateOpen ? (
                <>
                  <label>
                    <span>Допуск</span>
                    <select
                      aria-label="Допуск резистора"
                      value={String(c.selectedComponent.stateProperties?.['tolerancePercent'] ?? 5)}
                      onChange={(event) =>
                        c.setSelectedProperties(
                          { tolerancePercent: Number(event.target.value) },
                          'Допуск резистора изменён.',
                        )
                      }
                    >
                      {[1, 2, 5, 10].map((tolerance) => (
                        <option key={tolerance} value={tolerance}>
                          ±{tolerance}%
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Допустимая мощность</span>
                    <select
                      aria-label="Допустимая мощность резистора"
                      value={String(
                        c.selectedComponent.stateProperties?.['powerRatingWatt'] ?? 0.25,
                      )}
                      onChange={(event) =>
                        c.setSelectedProperties(
                          { powerRatingWatt: Number(event.target.value) },
                          'Допустимая мощность резистора изменена.',
                        )
                      }
                    >
                      {[0.125, 0.25, 0.5, 1, 2].map((watts) => (
                        <option key={watts} value={watts}>
                          {watts} Вт
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : null}
              {c.selectedComponent.kind === 'switch' ? (
                <fieldset className="workbench-state-controls workbench-contact-controls">
                  <legend>Положение ползункового переключателя</legend>
                  <div
                    className="workbench-spdt-position-control"
                    role="group"
                    aria-label="Положение ползункового переключателя"
                  >
                    <button
                      type="button"
                      disabled={!c.simulationRunning}
                      aria-pressed={spdtThrowFromState(c.selectedComponent.state) === 'left'}
                      onClick={() => c.setSelectedState(false)}
                    >
                      {c.selectedComponent.componentTypeId === 'switch-spst'
                        ? 'Замкнуто'
                        : 'Левый вывод'}
                    </button>
                    <button
                      type="button"
                      disabled={!c.simulationRunning}
                      aria-pressed={spdtThrowFromState(c.selectedComponent.state) === 'right'}
                      onClick={() => c.setSelectedState(true)}
                    >
                      {c.selectedComponent.componentTypeId === 'switch-spst'
                        ? 'Разомкнуто'
                        : 'Правый вывод'}
                    </button>
                  </div>
                  <p className="workbench-contact-summary" data-testid="spdt-contact-summary">
                    {c.selectedComponent.componentTypeId === 'switch-spst'
                      ? c.selectedComponent.state
                        ? 'Контакты разомкнуты.'
                        : 'Общий и левый контакты замкнуты.'
                      : `Общий контакт соединён с ${c.selectedComponent.state ? 'правым' : 'левым'} выводом.`}
                  </p>
                </fieldset>
              ) : null}
              {c.selectedComponent.kind === 'button' && stateOpen ? (
                <fieldset className="workbench-state-controls workbench-contact-controls">
                  <legend>Состояние тактовой кнопки</legend>
                  <p className="workbench-contact-summary" data-testid="button-contact-summary">
                    <strong>{c.selectedComponent.state === true ? 'Нажата' : 'Отпущена'}</strong>
                    <span>
                      {c.selectedComponent.state === true
                        ? ' Две стороны сейчас соединены.'
                        : ' Две стороны разомкнуты.'}
                    </span>
                  </p>
                  <button
                    type="button"
                    className="workbench-momentary-button"
                    disabled={!c.simulationRunning}
                    aria-pressed={c.selectedComponent.state === true}
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      c.setSelectedState(true);
                    }}
                    onPointerUp={(event) => {
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                        event.currentTarget.releasePointerCapture(event.pointerId);
                      }
                      c.setSelectedState(false);
                    }}
                    onPointerCancel={() => c.setSelectedState(false)}
                    onLostPointerCapture={() => c.setSelectedState(false)}
                    onKeyDown={(event) => {
                      if (event.key === ' ' || event.key === 'Enter') c.setSelectedState(true);
                    }}
                    onKeyUp={(event) => {
                      if (event.key === ' ' || event.key === 'Enter') c.setSelectedState(false);
                    }}
                    onBlur={() => c.setSelectedState(false)}
                  >
                    Удерживать кнопку
                  </button>
                </fieldset>
              ) : null}
              {selectedPhotoresistor ? (
                <>
                  <label>
                    <span>Источник света</span>
                    <select
                      data-testid="photoresistor-light-source"
                      value={photoresistorLampId ?? ''}
                      disabled={c.simulationRunning}
                      onChange={(event) =>
                        c.setSelectedProperties({ lightSourceComponentId: event.target.value })
                      }
                    >
                      <option value="">Только фоновый свет</option>
                      {photoresistorLamps.map((lamp, index) => (
                        <option key={lamp.id} value={lamp.id}>
                          {lamp.name ?? 'Лампа накаливания'} ({index + 1})
                        </option>
                      ))}
                    </select>
                  </label>
                  {photoresistorLampId ? (
                    <label>
                      <span>Расстояние до лампы, см</span>
                      <input
                        key={`${c.selectedComponent.id}:${selectedPhotoresistor.distanceCm}`}
                        data-testid="photoresistor-light-distance"
                        type="number"
                        min={PHOTORESISTOR_PROFILE.optical.minimumDistanceCm}
                        max={PHOTORESISTOR_PROFILE.optical.maximumDistanceCm}
                        step="any"
                        defaultValue={selectedPhotoresistor.distanceCm}
                        disabled={c.simulationRunning}
                        onBlur={(event) => {
                          const input = event.currentTarget;
                          const value = input.valueAsNumber;
                          if (!input.validity.valid || !Number.isFinite(value)) {
                            input.value = String(selectedPhotoresistor.distanceCm);
                          } else if (value !== selectedPhotoresistor.distanceCm) {
                            c.setSelectedProperties({ lightSourceDistanceCm: value });
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        }}
                      />
                    </label>
                  ) : null}
                </>
              ) : null}
              {c.selectedComponent.componentTypeId === 'soil-moisture-sensor' ? (
                <>
                  <label>
                    <span>Модель</span>
                    <input
                      aria-label="Модель датчика влажности"
                      value="Резистивный модуль"
                      readOnly
                    />
                  </label>
                  <label>
                    <span>Влажность, %</span>
                    <input
                      aria-label="Влажность почвы, %"
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      value={Number(c.selectedComponent.stateProperties?.['moisturePercent'] ?? 50)}
                      onChange={(event) => {
                        const value = event.target.valueAsNumber;
                        if (Number.isFinite(value) && value >= 0 && value <= 100)
                          c.setSelectedProperties({ moisturePercent: value });
                      }}
                    />
                  </label>
                </>
              ) : null}
              {c.selectedComponent.componentTypeId === 'ultrasonic-sensor' ||
              c.selectedComponent.componentTypeId === 'ultrasonic-hc-sr04' ? (
                <UltrasonicDistanceControls
                  componentTypeId={
                    c.selectedComponent.componentTypeId === 'ultrasonic-hc-sr04'
                      ? 'ultrasonic-hc-sr04'
                      : 'ultrasonic-sensor'
                  }
                  distanceMeters={Number(
                    c.selectedComponent.stateProperties?.['distanceMeters'] ?? 1,
                  )}
                  onChange={(distanceMeters) => c.setSelectedProperties({ distanceMeters })}
                />
              ) : null}
              {c.selectedComponent.componentTypeId === 'temperature-sensor' ? (
                <>
                  <label>
                    <span>Модель</span>
                    <input aria-label="Модель датчика температуры" value="TMP36 · TO-92" readOnly />
                  </label>
                  <label>
                    <span>Температура, °C</span>
                    <input
                      aria-label="Температура TMP36, °C"
                      type="number"
                      min="-40"
                      max="125"
                      step="1"
                      value={Number(
                        c.selectedComponent.stateProperties?.['temperatureCelsius'] ?? 25,
                      )}
                      onChange={(event) => {
                        const value = event.target.valueAsNumber;
                        if (Number.isFinite(value) && value >= -40 && value <= 125)
                          c.setSelectedProperties({ temperatureCelsius: value });
                      }}
                    />
                  </label>
                </>
              ) : null}
              {c.selectedComponent.kind === 'potentiometer' && stateOpen ? (
                <label>
                  <span>Положение</span>
                  <input
                    aria-label="Положение движка"
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    disabled={!c.simulationRunning}
                    value={c.selectedComponent.wiperPosition ?? 0.5}
                    onChange={(event) => c.setSelectedWiper(Number(event.target.value))}
                  />
                </label>
              ) : null}
              {(selectedIsDcMotor || selectedIsGearmotor) && stateOpen ? (
                <label className="workbench-toggle-property">
                  <span>
                    {selectedIsGearmotor ? 'Заблокировать выходной вал' : 'Заблокировать вал'}
                  </span>
                  <input
                    aria-label={
                      selectedIsGearmotor
                        ? 'Заблокировать выходной вал мотор-редуктора'
                        : 'Заблокировать вал двигателя'
                    }
                    type="checkbox"
                    disabled={!c.simulationRunning}
                    checked={c.selectedComponent.stateProperties?.['shaftLocked'] === true}
                    onChange={(event) => c.setSelectedMotorShaftLocked(event.target.checked)}
                  />
                </label>
              ) : null}

              {selectedIsGearmotor && stateOpen && selectedMotorProfile?.ok ? (
                <fieldset className="workbench-state-controls workbench-gearmotor-controls">
                  <legend>Настройки мотор-редуктора</legend>
                  <div className="workbench-gearmotor-fixed-profile">
                    <span>Редуктор</span>
                    <strong>1:48 · TT · 3–6 В</strong>
                  </div>
                  <label>
                    <span>Нагрузка на вал, мН·м</span>
                    <input
                      aria-label="Нагрузка на выходном валу мотор-редуктора"
                      type="number"
                      min="0"
                      step="1"
                      disabled={c.simulationRunning}
                      value={
                        Number(
                          c.selectedComponent.stateProperties?.['outputLoadTorqueNewtonMeter'] ?? 0,
                        ) * 1_000
                      }
                      onChange={(event) =>
                        c.setSelectedProperties(
                          {
                            outputLoadTorqueNewtonMeter: Math.max(
                              0,
                              Number(event.target.value) / 1_000,
                            ),
                          },
                          'Нагрузка на выходном валу изменена.',
                        )
                      }
                    />
                  </label>
                  <div
                    className="workbench-motor-profile-summary"
                    data-testid="gearmotor-profile-summary"
                  >
                    <span>Сейчас доступна одна подтверждённая версия.</span>
                    <small>Другие редукторы появятся только со своим проверенным корпусом.</small>
                  </div>
                </fieldset>
              ) : null}

              {c.selectedComponent.kind === 'transistor' && stateOpen ? (
                <fieldset className="workbench-state-controls workbench-transistor-controls">
                  <legend>
                    {transistorType === 'fet'
                      ? 'Полевой транзистор (N-канал)'
                      : transistorType === 'pnp'
                        ? 'PNP-транзистор'
                        : 'NPN-транзистор'}
                  </legend>
                  {transistorType === 'fet' ? (
                    <label>
                      <span>Пороговое напряжение затвора, В</span>
                      <input
                        type="number"
                        min="0.5"
                        max="5"
                        step="0.1"
                        value={Number(
                          c.selectedComponent.stateProperties?.['thresholdVoltage'] ??
                            c.selectedComponent.value,
                        )}
                        onChange={(event) =>
                          c.setSelectedProperties(
                            { thresholdVoltage: Number(event.target.value) },
                            'Пороговое напряжение транзистора изменено.',
                          )
                        }
                      />
                    </label>
                  ) : (
                    <label>
                      <span>Усиление hFE</span>
                      <input
                        aria-label="Номинальный коэффициент усиления транзистора hFE"
                        type="number"
                        min="1"
                        max="1000"
                        step="1"
                        value={Number(
                          c.selectedComponent.stateProperties?.['currentGain'] ??
                            c.selectedComponent.value,
                        )}
                        onChange={(event) =>
                          c.setSelectedProperties(
                            { currentGain: Number(event.target.value) },
                            'Коэффициент усиления транзистора изменён.',
                          )
                        }
                      />
                    </label>
                  )}
                  <div
                    className={`workbench-transistor-state${transistorOverloaded ? ' overload' : ''}`}
                    data-testid="transistor-state-summary"
                  >
                    <strong>{transistorStateLabel}</strong>
                    <small>{transistorStateExplanation}</small>
                  </div>
                  {transistorType === 'npn' && measurement ? (
                    <dl className="workbench-transistor-currents" aria-label="Токи транзистора">
                      <div>
                        <dt>Ток управления (база)</dt>
                        <dd>{((measurement.baseCurrent ?? 0) * 1_000).toFixed(2)} мА</dd>
                      </div>
                      <div>
                        <dt>Ток нагрузки (коллектор)</dt>
                        <dd>{((measurement.collectorCurrent ?? 0) * 1_000).toFixed(2)} мА</dd>
                      </div>
                      <div>
                        <dt>Общий ток (эмиттер)</dt>
                        <dd>{((measurement.emitterCurrent ?? 0) * 1_000).toFixed(2)} мА</dd>
                      </div>
                    </dl>
                  ) : null}
                </fieldset>
              ) : null}

              {c.selectedEntry.key === 'led-5mm' ? (
                <label>
                  <span>цвет</span>
                  <select
                    aria-label="Цвет светодиода"
                    value={String(c.selectedComponent.stateProperties?.['ledColour'] ?? 'red')}
                    onChange={(event) =>
                      c.setSelectedProperties(
                        { ledColour: event.target.value },
                        'Цвет LED изменён.',
                      )
                    }
                  >
                    {LED_COLOUR_OPTIONS.map((colour) => (
                      <option key={colour.value} value={colour.value}>
                        {colour.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {selectedIsRgbLed ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls"
                  data-testid="rgb-led-primary-controls"
                >
                  <legend>RGB-светодиод</legend>
                  <label>
                    <span>Общий вывод</span>
                    <select
                      aria-label="Тип общего вывода RGB-светодиода"
                      value={String(
                        c.selectedComponent.stateProperties?.['commonMode'] ?? 'common-cathode',
                      )}
                      onChange={(event) =>
                        c.setSelectedProperties({ commonMode: event.target.value })
                      }
                    >
                      <option value="common-cathode">Общий катод</option>
                      <option value="common-anode">Общий анод</option>
                    </select>
                  </label>
                  <label>
                    <span>Распиновка</span>
                    <select
                      aria-label="Разводка выводов RGB-светодиода"
                      value={String(c.selectedComponent.stateProperties?.['pinLayout'] ?? 'RCBG')}
                      onChange={(event) =>
                        c.setSelectedProperties({ pinLayout: event.target.value })
                      }
                    >
                      <option value="RCBG">R · COM · B · G</option>
                      <option value="RCGB">R · COM · G · B</option>
                      <option value="BRCG">B · R · COM · G</option>
                    </select>
                  </label>
                </fieldset>
              ) : null}

              {c.selectedEntry.key === 'seven-segment-display' ? (
                <fieldset
                  className="workbench-state-controls workbench-primary-controls"
                  data-testid="seven-segment-primary-controls"
                >
                  <legend>Семисегментный индикатор</legend>
                  <label>
                    <span>Общий вывод</span>
                    <select
                      aria-label="Тип общего вывода семисегментного индикатора"
                      value={String(
                        c.selectedComponent.stateProperties?.['commonMode'] ?? 'common-cathode',
                      )}
                      onChange={(event) =>
                        c.setSelectedProperties({ commonMode: event.target.value })
                      }
                    >
                      <option value="common-cathode">Общий катод</option>
                      <option value="common-anode">Общий анод</option>
                    </select>
                  </label>
                  <label>
                    <span>Цвет</span>
                    <select
                      aria-label="Цвет сегментов индикатора"
                      value={String(c.selectedComponent.stateProperties?.['segmentColor'] ?? 'red')}
                      onChange={(event) =>
                        c.setSelectedProperties(
                          { segmentColor: event.target.value },
                          'Цвет индикатора изменён.',
                        )
                      }
                    >
                      {SEVEN_SEGMENT_COLOUR_OPTIONS.map((colour) => (
                        <option key={colour.value} value={colour.value}>
                          {colour.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {stateOpen ? (
                    <p className="workbench-component-note">
                      COM1 и COM2 электрически соединены внутри корпуса.
                    </p>
                  ) : null}
                </fieldset>
              ) : null}

              {c.selectedComponent.kind === 'breadboard' && stateOpen ? (
                <div className="workbench-breadboard-summary">
                  <strong>{c.selectedComponent.pinIds?.length ?? 0} отверстий</strong>
                  <span>Шаг 2,54 мм · внутренние группы активны</span>
                </div>
              ) : null}

              {stateOpen && !selectedIsRgbLed && !selectedIsSevenSegment ? (
                <dl
                  className="workbench-terminal-list"
                  aria-label="Подключение выводов"
                  data-testid={selectedIsArduino ? 'arduino-pin-details' : undefined}
                >
                  {Object.entries(c.selectedEntry.terminals)
                    .slice(0, c.selectedComponent.kind === 'breadboard' ? 0 : undefined)
                    .map(([terminal, spec]) => {
                      const connected =
                        c.terminalConnectionCount(c.selectedComponent!.id, terminal) > 0;
                      const voltage = measurement?.terminalVoltages[terminal];
                      return (
                        <div key={terminal}>
                          <dt>{spec?.label ?? terminal}</dt>
                          <dd
                            className={`workbench-terminal-status${connected ? ' connected' : ''}${
                              selectedIsArduino ? ' arduino-pin-status' : ''
                            }`}
                            title={c.terminalConnectionLabel(c.selectedComponent!.id, terminal)}
                          >
                            {connected ? 'Подключён' : 'Свободен'}
                            {c.simulationRunning && voltage !== undefined
                              ? ` · ${voltage.toFixed(3)} В`
                              : ''}
                            {c.simulationRunning && selectedIsArduino
                              ? arduinoPinRuntimeLabel(terminal, measurement)
                              : ''}
                          </dd>
                        </div>
                      );
                    })}
                </dl>
              ) : null}

              {stateOpen && Object.keys(c.selectedComponent.holeBindings ?? {}).length > 0 ? (
                <div className="workbench-hole-bindings" data-testid="hole-bindings">
                  <strong>Отверстия макетки</strong>
                  {Object.entries(c.selectedComponent.holeBindings ?? {}).map(
                    ([pinId, binding]) => (
                      <span key={pinId}>
                        {pinId} → {binding.holeId}
                      </span>
                    ),
                  )}
                </div>
              ) : null}

              {stateOpen &&
              measurement &&
              selectedIsGearmotor &&
              measurement.motorRpm !== undefined &&
              selectedMotorProfile?.ok ? (
                <GearmotorMeasurements
                  measurement={measurement}
                  gearRatio={selectedMotorProfile.profile.transmission.gearRatio.value}
                />
              ) : null}

              {stateOpen && selectedIsRgbLed ? (
                <RgbLedMeasurements
                  measurement={measurement}
                  isConnected={(terminal) =>
                    c.terminalConnectionCount(c.selectedComponent!.id, terminal) > 0
                  }
                />
              ) : null}

              {stateOpen && selectedIsSevenSegment ? (
                <SevenSegmentMeasurements
                  measurement={measurement}
                  nativePort={c.simulationRunning ? c.nativeOpticalPresentation : null}
                  componentId={c.selectedComponent.id}
                  isConnected={(terminal) =>
                    c.terminalConnectionCount(c.selectedComponent!.id, terminal) > 0
                  }
                />
              ) : null}

              {stateOpen && selectedIsMultimeter ? (
                <dl className="workbench-measurements" data-testid="multimeter-reference-profile">
                  <div>
                    <dt>Измерение</dt>
                    <dd>
                      {c.simulationRunning && measurement?.measurementMode
                        ? multimeterReading(measurement, true)
                        : 'Моделирование остановлено'}
                    </dd>
                  </div>
                  <div>
                    <dt>{measurement?.measurementMode === 'resistance' ? 'Щупы' : 'Полярность'}</dt>
                    <dd>
                      {measurement?.measurementMode === 'resistance'
                        ? 'V/Ω/mA и COM · полярность не важна'
                        : 'V/Ω/mA минус COM'}
                    </dd>
                  </div>
                  {measurement?.measurementMode === 'dc-current' ? (
                    <>
                      <div>
                        <dt>Шунт</dt>
                        <dd>{(measurement.meterShuntResistanceOhm ?? 1.8).toFixed(1)} Ом</dd>
                      </div>
                      <div>
                        <dt>Падение на приборе</dt>
                        <dd>{((measurement.meterBurdenVoltageVolt ?? 0) * 1_000).toFixed(1)} мВ</dd>
                      </div>
                      <div>
                        <dt>Предохранитель</dt>
                        <dd>
                          {measurement.meterFuseState === 'blown'
                            ? 'Перегорел'
                            : `Исправен · ${((measurement.meterFuseRatingAmp ?? 0.44) * 1_000).toFixed(0)} мА`}
                        </dd>
                      </div>
                      <div>
                        <dt>Подключение</dt>
                        <dd>Последовательно с нагрузкой</dd>
                      </div>
                    </>
                  ) : measurement?.measurementMode === 'resistance' ? (
                    <>
                      <div>
                        <dt>Диапазон</dt>
                        <dd>
                          Авто · до{' '}
                          {formatMeterResistance(measurement.meterResistanceRangeOhm ?? 50_000_000)}
                        </dd>
                      </div>
                      <div>
                        <dt>Измерительный сигнал</dt>
                        <dd>
                          {(measurement.meterTestVoltageVolt ?? 1).toFixed(1)} В ·{' '}
                          {((measurement.meterTestCurrentAmp ?? 0) * 1_000).toFixed(3)} мА
                        </dd>
                      </div>
                      <div>
                        <dt>Питание в цепи</dt>
                        <dd>
                          {measurement.meterExternalPowerPresent
                            ? 'Есть между щупами — измерение остановлено'
                            : 'Между щупами не обнаружено'}
                        </dd>
                      </div>
                      <div>
                        <dt>Подключение</dt>
                        <dd>Параллельно обесточенному компоненту</dd>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <dt>Входное сопротивление</dt>
                        <dd>
                          {(
                            (measurement?.meterInputResistanceOhm ?? 10_000_000) / 1_000_000
                          ).toFixed(0)}{' '}
                          МОм
                        </dd>
                      </div>
                      <div>
                        <dt>Ток через вход</dt>
                        <dd>{(Math.abs(measurement?.current ?? 0) * 1_000_000).toFixed(3)} мкА</dd>
                      </div>
                      <div>
                        <dt>Подключение</dt>
                        <dd>Параллельно измеряемому участку</dd>
                      </div>
                    </>
                  )}
                </dl>
              ) : null}

              {stateOpen && measurement && !selectedIsGearmotor && technicalMetrics.length > 0 ? (
                <dl
                  className="workbench-measurements"
                  data-profile-family={informationProfile?.componentFamilyId}
                >
                  {technicalMetrics.map((metric) => (
                    <div key={metric.metricId}>
                      <dt>{metric.label}</dt>
                      <dd>
                        {typeof metric.value === 'number'
                          ? metric.value.toFixed(metric.precision)
                          : metric.value}{' '}
                        {metric.unit}
                      </dd>
                    </div>
                  ))}
                  {measurement.powerUtilizationPercent !== undefined ? (
                    <div>
                      <dt>Нагрузка по мощности</dt>
                      <dd>{measurement.powerUtilizationPercent.toFixed(0)}%</dd>
                    </div>
                  ) : null}
                  {measurement.currentUtilizationPercent !== undefined ? (
                    <div>
                      <dt>Нагрузка по току</dt>
                      <dd>{measurement.currentUtilizationPercent.toFixed(0)}%</dd>
                    </div>
                  ) : null}
                  {c.selectedEntry.key === 'dc-motor' && measurement.motorRpm !== undefined ? (
                    <>
                      <div>
                        <dt>Рабочий диапазон</dt>
                        <dd>
                          {(measurement.operatingVoltageMinVolt ?? 0).toFixed(0)}–
                          {(measurement.operatingVoltageMaxVolt ?? 0).toFixed(0)} В
                        </dd>
                      </div>
                      <div>
                        <dt>Состояние напряжения</dt>
                        <dd>
                          {measurement.motorVoltageState === 'overvoltage'
                            ? 'Выше рабочего диапазона'
                            : measurement.motorVoltageState === 'below_range'
                              ? 'Ниже рабочего диапазона'
                              : 'В рабочем диапазоне'}
                        </dd>
                      </div>
                      <div data-testid="dc-motor-rpm-measurement">
                        <dt>Скорость</dt>
                        <dd>{Math.round(measurement.motorRpm)} об/мин</dd>
                      </div>
                      <div>
                        <dt>Направление</dt>
                        <dd>{motorDirectionLabel(measurement.direction)}</dd>
                      </div>
                      <div>
                        <dt>Электромагнитный момент</dt>
                        <dd>
                          {((measurement.electromagneticTorqueNewtonMeter ?? 0) * 1_000).toFixed(2)}{' '}
                          мН·м
                        </dd>
                      </div>
                      <div>
                        <dt>Нагрузка на валу</dt>
                        <dd>
                          {((measurement.outputLoadTorqueNewtonMeter ?? 0) * 1_000).toFixed(2)} мН·м
                        </dd>
                      </div>
                      <div>
                        <dt>Нагрев обмотки I²R</dt>
                        <dd>{(measurement.copperLossWatt ?? 0).toFixed(3)} Вт</dd>
                      </div>
                      <div>
                        <dt>Обмотка</dt>
                        <dd>
                          {measurement.windingFailureMode === 'winding_open'
                            ? 'Перегорела — цепь разомкнута'
                            : measurement.motorOperatingMode === 'stalled'
                              ? 'Вал заблокирован'
                              : 'Исправна'}
                        </dd>
                      </div>
                    </>
                  ) : null}
                  {selectedIsVibrationMotor && measurement.vibrationFrequencyHz !== undefined ? (
                    <>
                      <div>
                        <dt>Рабочий диапазон</dt>
                        <dd>
                          {(measurement.operatingVoltageMinVolt ?? 0).toFixed(1)}–
                          {(measurement.operatingVoltageMaxVolt ?? 0).toFixed(1)} В
                        </dd>
                      </div>
                      <div>
                        <dt>Состояние питания</dt>
                        <dd>{motorVoltageStateLabel(measurement.motorVoltageState)}</dd>
                      </div>
                      <div>
                        <dt>Пуск от покоя</dt>
                        <dd>от {(measurement.startingVoltageMinVolt ?? 2.3).toFixed(1)} В</dd>
                      </div>
                      <div data-testid="vibration-motor-frequency-measurement">
                        <dt>Частота вибрации</dt>
                        <dd>{measurement.vibrationFrequencyHz.toFixed(1)} Гц</dd>
                      </div>
                      <div data-testid="vibration-motor-level-measurement">
                        <dt>Интенсивность</dt>
                        <dd>{(measurement.vibrationLevelPercent ?? 0).toFixed(0)}%</dd>
                      </div>
                      <div>
                        <dt>Ускорение корпуса</dt>
                        <dd>{(measurement.vibrationAccelerationG ?? 0).toFixed(2)} g</dd>
                      </div>
                      <div>
                        <dt>Обмотка</dt>
                        <dd>
                          {measurement.windingFailureMode === 'winding_open'
                            ? 'Перегорела — цепь разомкнута'
                            : 'Исправна'}
                        </dd>
                      </div>
                    </>
                  ) : null}
                  {measurement.temperatureCelsius !== undefined ? (
                    <div>
                      <dt>Температура</dt>
                      <dd>{measurement.temperatureCelsius.toFixed(1)} °C</dd>
                    </div>
                  ) : null}
                  {measurement.accumulatedDamagePercent !== undefined &&
                  measurement.accumulatedDamagePercent > 0 ? (
                    <div>
                      <dt>Накопленный износ</dt>
                      <dd>{measurement.accumulatedDamagePercent.toFixed(0)}%</dd>
                    </div>
                  ) : null}
                  {measurement.internalResistanceOhm !== undefined ? (
                    <div>
                      <dt>Внутреннее сопротивление</dt>
                      <dd>{measurement.internalResistanceOhm.toFixed(3)} Ом</dd>
                    </div>
                  ) : null}
                  {measurement.voltageSag !== undefined ? (
                    <div>
                      <dt>Просадка напряжения</dt>
                      <dd>{measurement.voltageSag.toFixed(3)} В</dd>
                    </div>
                  ) : null}
                  {measurement.internalPower !== undefined ? (
                    <div>
                      <dt>Нагрев источника</dt>
                      <dd>{measurement.internalPower.toFixed(3)} Вт</dd>
                    </div>
                  ) : null}
                  {selectedIsAdjustableSource && measurement.regulationMode ? (
                    <>
                      <div>
                        <dt>Выход</dt>
                        <dd>{measurement.regulatedOutputEnabled ? 'Включён' : 'Выключен'}</dd>
                      </div>
                      <div>
                        <dt>Режим стабилизации</dt>
                        <dd>
                          {measurement.regulationMode === 'cc'
                            ? 'CC · ограничение тока'
                            : measurement.regulationMode === 'cv'
                              ? 'CV · стабилизация напряжения'
                              : 'Выход выключен'}
                        </dd>
                      </div>
                      <div>
                        <dt>Уставка</dt>
                        <dd>{(measurement.voltageSetpointVolt ?? 0).toFixed(1)} В</dd>
                      </div>
                      <div>
                        <dt>Предел тока</dt>
                        <dd>{(measurement.currentLimitAmp ?? 0).toFixed(2)} А</dd>
                      </div>
                    </>
                  ) : null}
                  {selectedIsSignalGenerator && measurement.signalWaveform ? (
                    <>
                      <div>
                        <dt>Выход</dt>
                        <dd>{measurement.signalOutputEnabled ? 'Включён' : 'Выключен'}</dd>
                      </div>
                      <div>
                        <dt>Форма</dt>
                        <dd>
                          {measurement.signalWaveform === 'square'
                            ? 'Меандр'
                            : measurement.signalWaveform === 'triangle'
                              ? 'Треугольник'
                              : 'Синус'}
                        </dd>
                      </div>
                      <div>
                        <dt>Частота</dt>
                        <dd>{(measurement.signalFrequencyHz ?? 0).toLocaleString('ru-RU')} Гц</dd>
                      </div>
                      <div>
                        <dt>Амплитуда</dt>
                        <dd>{(measurement.signalAmplitudeVpp ?? 0).toFixed(2)} Vpp</dd>
                      </div>
                      <div>
                        <dt>Смещение</dt>
                        <dd>{(measurement.signalOffsetVolt ?? 0).toFixed(2)} В</dd>
                      </div>
                    </>
                  ) : null}
                  {selectedIsOscilloscope &&
                  measurement.oscilloscopeInputVoltageVolt !== undefined ? (
                    <>
                      <div>
                        <dt>Напряжение входа</dt>
                        <dd>{measurement.oscilloscopeInputVoltageVolt.toFixed(3)} В</dd>
                      </div>
                      <div>
                        <dt>Частота</dt>
                        <dd>
                          {measurement.oscilloscopeFrequencyHz === undefined
                            ? 'Постоянный уровень'
                            : `${measurement.oscilloscopeFrequencyHz.toLocaleString('ru-RU')} Гц`}
                        </dd>
                      </div>
                      <div>
                        <dt>Размах</dt>
                        <dd>{(measurement.oscilloscopeAmplitudeVpp ?? 0).toFixed(2)} Vpp</dd>
                      </div>
                      <div>
                        <dt>Входное сопротивление</dt>
                        <dd>
                          {((measurement.oscilloscopeInputResistanceOhm ?? 0) / 1_000_000).toFixed(
                            0,
                          )}{' '}
                          МОм
                        </dd>
                      </div>
                    </>
                  ) : null}
                  {c.selectedEntry.key === 'electrolytic-capacitor' &&
                  measurement.voltageRatingVolt !== undefined ? (
                    <>
                      <div data-testid="capacitor-polarity-state">
                        <dt>Полярность сейчас</dt>
                        <dd>
                          {measurement.voltageDrop < -0.1
                            ? 'Напряжение обратного знака'
                            : 'По маркировке +/−'}
                        </dd>
                      </div>
                      <div>
                        <dt>Допустимое напряжение</dt>
                        <dd>{measurement.voltageRatingVolt.toFixed(0)} В</dd>
                      </div>
                    </>
                  ) : null}
                  {(c.selectedComponent.kind === 'diode' || c.selectedComponent.kind === 'led') &&
                  measurement.reverseVoltageLimitVolt !== undefined ? (
                    <>
                      <div>
                        <dt>
                          {c.selectedComponent.kind === 'led'
                            ? 'Номинальный ток'
                            : 'Длительный ток'}
                        </dt>
                        <dd>
                          {((measurement.continuousCurrentLimitAmp ?? 0) * 1000).toFixed(0)} мА
                        </dd>
                      </div>
                      {c.selectedComponent.kind === 'led' &&
                      measurement.destructiveCurrentLimitAmp !== undefined ? (
                        <div>
                          <dt>Разрушительный ток</dt>
                          <dd>{(measurement.destructiveCurrentLimitAmp * 1000).toFixed(0)} мА</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>Обратный предел</dt>
                        <dd>{(measurement.reverseVoltageLimitVolt ?? 0).toFixed(0)} В</dd>
                      </div>
                    </>
                  ) : null}
                  {measurement.lit !== undefined && c.selectedComponent.kind !== 'led' ? (
                    <div>
                      <dt>Состояние</dt>
                      <dd>
                        {c.selectedComponent.kind === 'lamp'
                          ? filamentStateLabel(measurement.filamentState)
                          : measurement.lit
                            ? 'Активен'
                            : 'Не активен'}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}
              {stateOpen && selectedIsLamp ? (
                <dl className="workbench-measurements" data-testid="lamp-reference-profile">
                  <div>
                    <dt>Опорная лампа</dt>
                    <dd>T-1, два штырька</dd>
                  </div>
                  <div>
                    <dt>Номинал</dt>
                    <dd>
                      {INCANDESCENT_LAMP_PROFILE.ratedVoltageVolt} В ·{' '}
                      {(INCANDESCENT_LAMP_PROFILE.ratedCurrentAmp * 1_000).toFixed(0)} мА ·{' '}
                      {INCANDESCENT_LAMP_PROFILE.ratedPowerWatt.toFixed(1)} Вт
                    </dd>
                  </div>
                  <div>
                    <dt>Сопротивление нити сейчас</dt>
                    <dd>{(measurement?.effectiveResistanceOhm ?? 2.4).toFixed(2)} Ом</dd>
                  </div>
                  <div>
                    <dt>Нагрузка по напряжению</dt>
                    <dd>{(measurement?.voltageUtilizationPercent ?? 0).toFixed(0)}%</dd>
                  </div>
                </dl>
              ) : null}
              {stateOpen && selectedPhotoresistor ? (
                <dl
                  className="workbench-measurements"
                  data-testid="photoresistor-reference-profile"
                >
                  <div>
                    <dt>Освещённость</dt>
                    <dd>{formatIlluminanceLux(selectedPhotoresistor.lux)}</dd>
                  </div>
                  <div>
                    <dt>Условия</dt>
                    <dd>{photoresistorLightCondition(selectedPhotoresistor.lux)}</dd>
                  </div>
                  <div>
                    <dt>Сопротивление сейчас</dt>
                    <dd>
                      {measurement?.deviceHealth === 'failed_open'
                        ? 'Обрыв цепи'
                        : formatPhotoresistorResistance(selectedPhotoresistor.resistanceOhm)}
                    </dd>
                  </div>
                  <div>
                    <dt>Опорный профиль</dt>
                    <dd>{PHOTORESISTOR_PROFILE.referenceClass}</dd>
                  </div>
                  <div>
                    <dt>Зависимость</dt>
                    <dd>Больше света → меньше сопротивление</dd>
                  </div>
                </dl>
              ) : null}
              {stateOpen && selectedLedProfile && selectedLedColourLabel ? (
                <dl className="workbench-measurements" data-testid="led-reference-profile">
                  <div>
                    <dt>Опорный компонент</dt>
                    <dd>Светодиод 5 мм · {selectedLedColourLabel}</dd>
                  </div>
                  <div>
                    <dt>Прямое напряжение при 20 мА</dt>
                    <dd>
                      {ledForwardVoltageAtCurrent(
                        selectedLedProfile.nominalCurrentAmp,
                        selectedLedProfile,
                      ).toFixed(2)}{' '}
                      В
                    </dd>
                  </div>
                </dl>
              ) : null}
              <InspectorDiagnostics controller={controller} stateOpen={stateOpen} />
            </div>
          ) : null}

          {c.selectedWire ? (
            <div
              className="workbench-inspector-body workbench-wire-inspector-compact"
              data-testid="wire-inspector-compact"
            >
              <div className="workbench-wire-swatches" aria-label="Цвет выбранного провода">
                {WIRE_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={(c.selectedWire?.color ?? '#e3212b') === color ? 'active' : ''}
                    style={{ background: color }}
                    onClick={() => c.setWireColor(color)}
                    aria-label={`Цвет провода: ${WIRE_COLOR_NAMES[color]}`}
                    title={WIRE_COLOR_NAMES[color]}
                    aria-pressed={(c.selectedWire?.color ?? '#e3212b') === color}
                    disabled={c.simulationRunning}
                  />
                ))}
              </div>
              <div className="workbench-wire-compact-actions">
                <button
                  type="button"
                  onClick={c.removeWireBends}
                  aria-label="Выпрямить провод"
                  title="Выпрямить провод"
                >
                  <WireIcon />
                </button>
                <button
                  type="button"
                  className="workbench-wire-delete"
                  onClick={c.removeSelection}
                  aria-label="Удалить провод"
                  title="Удалить провод"
                >
                  <DeleteIcon className="workbench-delete-icon" />
                </button>
                <details className="workbench-wire-more">
                  <summary aria-label="Ещё действия с проводом" title="Ещё действия с проводом">
                    …
                  </summary>
                  <div className="workbench-wire-more-menu">
                    <button type="button" onClick={() => c.beginReconnect('from')}>
                      Переподключить начало
                    </button>
                    <button type="button" onClick={() => c.beginReconnect('to')}>
                      Переподключить конец
                    </button>
                  </div>
                </details>
              </div>
            </div>
          ) : null}
        </aside>
      ) : null}
    </>
  );
}
