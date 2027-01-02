import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ComponentResult, SchematicComponent } from '../api';
import type { CatalogEntry, ComponentVisualState } from './component-catalog';
import { visualAsset, SPST_COMPONENT_TYPE } from './component-catalog';
import {
  LINE_SENSOR_DIGITAL,
  isLineSensorType,
  lineReflectance,
  lineSensorReading,
  lineThresholdPercent,
} from './line-sensor';
import { OwnerServoVisual } from './OwnerServoVisual';
import { L298nLedOverlay } from './L298nLedOverlay';
import {
  subscribeSharedQuietAssetRecovery,
  dcMotorRuntimeMarkup,
  dcMotorVisualMotion,
  gearmotorRuntimeMarkup,
  gearmotorVisualPresentation,
  multimeterRuntimeMarkup,
  piezoRuntimeMarkup,
  potentiometerKnobAngle,
  potentiometerPointerTransform,
  potentiometerRuntimeMarkup,
  regulatedPowerSupplyRuntimeMarkup,
  oscilloscopeRuntimeMarkup,
  signalGeneratorRuntimeMarkup,
  RESISTOR_BAND_CSS,
  resistorBandState,
  rgbLedColour,
  rgbLedDisplayColour,
  rgbLedState,
  rgbLedVisualOpacity,
  SEVEN_SEGMENT_COLOUR_CSS,
  vibrationMotorRuntimeMarkup,
  vibrationMotorVisualMotion,
  WORLD_UNITS_PER_MM,
  instrumentReadoutStyle,
  type RgbCommonMode,
  type ResistorTolerancePercent,
  type SevenSegmentColour,
  type SevenSegmentId,
  type MultimeterVisualMode,
} from './production-asset-contracts';

/** One quality-derived optical frame requested by the workbench presenter. */
export interface LedAssetPreparation {
  readonly token: string;
  readonly asset: string;
}

/** A resource lease, not a claim that the browser has painted this frame. */
export interface LedAssetReadiness extends LedAssetPreparation {
  readonly componentId: string;
  readonly href: string;
  readonly element: SVGImageElement;
  readonly bindingRevision: number;
  readonly status: 'ready' | 'error' | 'invalidated';
  /** Hidden resources on this owner can skip warmup, never a timed frame lease. */
  readonly isResident?: ((asset: string) => boolean) | undefined;
  /** Valid only through the synchronous proposal, unless adopted by layout. */
  readonly reserve?: (request: LedAssetPreparation) => {
    lease: LedAssetReadiness;
    finish: () => void;
  } | null;
  readonly isCurrent: () => boolean;
  readonly isActive: () => boolean;
}

const TINKERCAD_MODEL_UNIT_MM = 0.254;
const TINKERCAD_MODEL_TO_WORLD = TINKERCAD_MODEL_UNIT_MM * WORLD_UNITS_PER_MM;
const TINKERCAD_RESISTOR_BODY =
  'M3.69-3.66c0-2.16,1.11-2.67,1.11-5.53s-3.35-3.81-3.58-4.55c-0.17-0.53-0.19-0.95-0.19-0.95s0.05-0.25-0.56-0.28-1.49,0.28-1.49,0.28-0.02,0.41-0.19,0.95C-1.45-13.01-4.8-12.06-4.8-9.2s1.11,3.37,1.11,5.53c0,0.99,0,6.05,0,7.04,0,2.16-1.11,2.67-1.11,5.53s3.35,3.81,3.58,4.55c0.17,0.53,0.19,0.95,0.19,0.95s-0.01,0.42,0.5,0.42,1.55-0.42,1.55-0.42,0.02-0.41,0.19-0.95c0.23-0.74,3.58-1.69,3.58-4.55S3.69,5.53,3.69,3.38C3.69,2.39,3.69-2.68,3.69-3.66z';
const TINKERCAD_RESISTOR_BAND_PATHS = [
  'M-4.8,8.91c0-0.7,0.07-1.25,0.17-1.73h9.26c0.1,0.48,0.17,1.03,0.17,1.73,0,0.3-0.04,0.57-0.11,0.82h-9.38c-0.06-0.25-0.11-0.53-0.11-0.82z',
  'M3.69,3.38c0-0.24,0-0.71,0-1.31h-7.38c0,0.6,0,1.07,0,1.31,0,0.49-0.06,0.89-0.15,1.25h7.68c-0.09-0.37-0.15-0.77-0.15-1.25z',
  'M3.69-3.06h-7.38c0,0.63,0,1.58,0,2.56h7.38C3.69-1.48,3.69-2.43,3.69-3.06z',
  'M-4.8-9.2c0,0.22,0.02,0.41,0.03,0.6h9.53c0.01-0.2,0.03-0.38,0.03-0.6,0-0.13-0.01-0.25-0.03-0.37h-9.53C-4.78-9.45-4.8-9.33-4.8-9.2z',
] as const;
const TINKERCAD_BUTTON_FRAME =
  'M11-11.5c0.28,0,0.5,0.22,0.5,0.5v22c0,0.28-0.22,0.5-0.5,0.5h-22c-0.28,0-0.5-0.22-0.5-0.5v-22c0-0.28,0.22-0.5,0.5-0.5H11 M11-12h-22c-0.55,0-1,0.45-1,1v22c0,0.55,0.45,1,1,1h22c0.55,0,1-0.45,1-1v-22C12-11.55,11.55-12,11-12L11-12z';
const TINKERCAD_BUTTON_RIM =
  'M0-6.99c-3.86,0-6.99,3.13-6.99,6.99S-3.86,6.99,0,6.99c3.86,0,6.99-3.13,6.99-6.99C6.99-3.86,3.86-6.99,0-6.99z M0,6.44c-3.56,0-6.43-2.88-6.43-6.44S-3.55-6.44,0-6.44c3.56,0,6.44,2.88,6.44,6.44S3.56,6.44,0,6.44z';
const TINKERCAD_POTENTIOMETER_KNOB =
  'M18.02,0.13c0-0.04,0.01-0.08,0.01-0.12c0-0.38-0.03-0.76-0.06-1.14L15.7-1.19c-0.01-0.11-0.01-0.23-0.02-0.34L17.9-2c-0.05-0.42-0.11-0.83-0.19-1.24l-2.25,0.2c-0.02-0.11-0.05-0.22-0.07-0.34l2.15-0.73c-0.1-0.41-0.19-0.82-0.31-1.22l-2.23,0.47c-0.03-0.11-0.08-0.21-0.12-0.32l2.05-0.98c-0.14-0.39-0.29-0.79-0.46-1.17L14.3-6.59c-0.05-0.1-0.1-0.21-0.15-0.31l1.92-1.21c-0.19-0.38-0.39-0.74-0.61-1.1l-2.05,0.98c-0.06-0.1-0.12-0.2-0.18-0.29l1.77-1.44c-0.23-0.35-0.49-0.68-0.74-1.01l-1.92,1.21c-0.07-0.09-0.14-0.19-0.21-0.27l1.58-1.62c-0.27-0.32-0.55-0.63-0.84-0.93l-1.76,1.43c-0.08-0.08-0.17-0.15-0.26-0.23l1.38-1.8c-0.31-0.28-0.62-0.57-0.94-0.83L9.7-12.39c-0.09-0.07-0.18-0.14-0.27-0.21l1.16-1.96c-0.34-0.25-0.69-0.48-1.04-0.7l-1.38,1.81c-0.1-0.06-0.2-0.12-0.29-0.18l0.92-2.09c-0.36-0.2-0.74-0.39-1.12-0.57l-1.15,1.95c-0.11-0.05-0.21-0.1-0.31-0.15l0.66-2.17c-0.39-0.16-0.78-0.3-1.18-0.43l-0.91,2.07c-0.11-0.03-0.22-0.06-0.33-0.1l0.4-2.23c-0.4-0.11-0.8-0.23-1.22-0.31l-0.67,2.18c-0.11-0.02-0.23-0.03-0.34-0.05l0.13-2.26c-0.41-0.06-0.83-0.12-1.25-0.16l-0.4,2.24C1-15.7,0.88-15.7,0.76-15.71l-0.13-2.27C0.42-17.98,0.21-18.01,0-18.01s-0.42,0.02-0.63,0.03l-0.13,2.27c-0.12,0.01-0.23,0.01-0.34,0.02l-0.4-2.24c-0.42,0.03-0.83,0.09-1.25,0.16l0.13,2.26c-0.11,0.02-0.23,0.03-0.34,0.05l-0.67-2.18c-0.41,0.08-0.81,0.2-1.22,0.31l0.4,2.23c-0.11,0.03-0.22,0.06-0.33,0.1l-0.91-2.07c-0.4,0.13-0.79,0.27-1.18,0.43l0.66,2.17c-0.11,0.05-0.21,0.1-0.31,0.15l-1.15-1.95c-0.38,0.18-0.76,0.36-1.12,0.56l0.92,2.09c-0.1,0.06-0.2,0.12-0.29,0.18l-1.38-1.81c-0.36,0.22-0.7,0.46-1.04,0.7l1.16,1.96c-0.09,0.07-0.19,0.14-0.27,0.21l-1.59-1.63c-0.33,0.26-0.64,0.54-0.94,0.83l1.38,1.8c-0.08,0.08-0.17,0.15-0.26,0.23l-1.76-1.43c-0.29,0.3-0.57,0.61-0.84,0.93l1.58,1.62c-0.07,0.09-0.14,0.18-0.21,0.27l-1.92-1.21c-0.26,0.33-0.51,0.66-0.74,1.01l1.77,1.44c-0.06,0.1-0.12,0.2-0.18,0.29l-2.05-0.98c-0.22,0.36-0.42,0.73-0.61,1.1l1.92,1.21c-0.05,0.1-0.1,0.2-0.15,0.31l-2.16-0.73c-0.17,0.38-0.32,0.77-0.46,1.17l2.05,0.98c-0.04,0.11-0.08,0.21-0.12,0.32l-2.23-0.47c-0.12,0.4-0.22,0.81-0.31,1.22l2.15,0.72c-0.02,0.11-0.05,0.22-0.07,0.34l-2.25-0.2C-17.78-2.83-17.85-2.42-17.9-2l2.22,0.47c-0.01,0.11-0.01,0.23-0.02,0.34l-2.27,0.07c-0.02,0.38-0.06,0.75-0.06,1.14c0,0.04,0.01,0.08,0.01,0.12l2.27,0.2c0,0.11,0.01,0.23,0.02,0.34l-2.24,0.33c0.02,0.42,0.05,0.84,0.1,1.25l2.27-0.07c0.02,0.11,0.03,0.22,0.05,0.33l-2.19,0.6c0.07,0.42,0.16,0.83,0.26,1.23l2.25-0.34c0.03,0.11,0.05,0.22,0.08,0.33l-2.11,0.86c0.12,0.4,0.27,0.8,0.42,1.19l2.19-0.6c0.04,0.11,0.07,0.22,0.12,0.32l-1.98,1.09c0.17,0.39,0.35,0.76,0.55,1.13l2.1-0.85c0.05,0.1,0.12,0.19,0.17,0.29l-1.84,1.32c0.21,0.36,0.43,0.73,0.66,1.07l2-1.1c0.06,0.09,0.14,0.18,0.2,0.27l-1.68,1.53c0.25,0.34,0.52,0.66,0.79,0.98l1.85-1.33c0.07,0.08,0.15,0.17,0.23,0.25l-1.49,1.72c0.29,0.3,0.6,0.59,0.91,0.87l1.67-1.53c0.08,0.07,0.16,0.15,0.25,0.23l-1.27,1.89c0.32,0.27,0.67,0.51,1.01,0.75l1.48-1.72c0.09,0.06,0.19,0.12,0.28,0.19l-1.03,2.02c0.35,0.23,0.71,0.45,1.08,0.65l1.27-1.89c0.1,0.05,0.2,0.1,0.3,0.15l-0.79,2.13c0.38,0.18,0.76,0.36,1.15,0.51l1.04-2.02c0.1,0.04,0.21,0.08,0.31,0.11l-0.53,2.21c0.4,0.14,0.8,0.25,1.21,0.36l0.79-2.13c0.11,0.03,0.21,0.06,0.32,0.08l-0.27,2.26c0.41,0.09,0.83,0.15,1.24,0.21l0.53-2.2c0.11,0.01,0.22,0.04,0.33,0.05v2.27c0.41,0.04,0.84,0.05,1.26,0.06l0.27-2.25c0.06,0,0.11,0.01,0.17,0.01s0.11-0.01,0.17-0.01l0.27,2.25C0.86,18,1.28,17.99,1.7,17.95v-2.27c0.11-0.01,0.22-0.04,0.33-0.05l0.53,2.2c0.42-0.06,0.84-0.12,1.24-0.21l-0.27-2.26c0.11-0.02,0.22-0.06,0.32-0.08l0.79,2.13c0.41-0.11,0.81-0.23,1.21-0.36l-0.53-2.21c0.1-0.04,0.21-0.07,0.31-0.11l1.04,2.03c0.39-0.16,0.77-0.33,1.15-0.51L7.03,14.1c0.1-0.05,0.2-0.09,0.3-0.15l1.27,1.89c0.37-0.2,0.72-0.43,1.08-0.65l-1.03-2.02c0.09-0.06,0.19-0.12,0.28-0.19l1.48,1.72c0.34-0.24,0.68-0.49,1.01-0.75l-1.27-1.89c0.09-0.07,0.16-0.15,0.25-0.23l1.67,1.53c0.31-0.28,0.62-0.57,0.91-0.87l-1.49-1.72c0.08-0.08,0.15-0.16,0.23-0.25l1.85,1.33c0.28-0.32,0.54-0.64,0.79-0.98l-1.68-1.53c0.07-0.09,0.14-0.18,0.2-0.27l2,1.1c0.24-0.35,0.45-0.71,0.66-1.07L13.7,7.78c0.06-0.1,0.12-0.19,0.17-0.29l2.1,0.85c0.19-0.37,0.38-0.75,0.55-1.13l-1.98-1.09c0.04-0.1,0.08-0.21,0.12-0.32l2.19,0.6c0.15-0.39,0.3-0.78,0.42-1.19l-2.11-0.86c0.03-0.11,0.06-0.22,0.08-0.33l2.25,0.34c0.1-0.4,0.19-0.82,0.26-1.23l-2.19-0.6c0.02-0.11,0.04-0.22,0.05-0.33l2.27,0.07c0.05-0.41,0.08-0.83,0.1-1.25l-2.24-0.33c0.01-0.11,0.02-0.22,0.02-0.34L18.02,0.13z';
const TINKERCAD_POTENTIOMETER_POINTER =
  'M2.56,15.52c0.03,0.53-0.85,2.87-2.57,2.87s-2.59-2.35-2.56-2.87l1.02-10.71c0.03-0.53,0.48-0.96,1.01-0.96h1.07c0.53,0,0.98,0.43,1.01,0.96L2.56,15.52z';

interface Props {
  readonly entry: CatalogEntry;
  readonly component: SchematicComponent;
  readonly width: number;
  readonly height: number;
  readonly visualState: ComponentVisualState;
  readonly effectiveBrightness?: number;
  readonly effectiveArduinoLActive?: boolean | undefined;
  readonly serialIndicator?: 'tx' | 'rx' | null;
  readonly effectiveSevenSegmentBrightness?: Readonly<Record<string, number>> | undefined;
  readonly preparedLedAsset?: LedAssetPreparation | undefined;
  readonly committedLedAsset?: LedAssetReadiness | undefined;
  readonly rollbackLedAsset?: LedAssetReadiness | undefined;
  readonly onLedAssetReadiness?: ((event: LedAssetReadiness) => void) | undefined;
  readonly result?: ComponentResult | undefined;
  readonly selected?: boolean;
  readonly selectionOffset?: number;
  readonly simulationRunning?: boolean;
  readonly simulationTimeMs?: number;
  readonly onSwitchActuate?: (() => void) | undefined;
  readonly onArduinoReset?: (() => void) | undefined;
  readonly onMultimeterModeChange?:
    ((mode: 'dc-voltage' | 'dc-current' | 'resistance') => void) | undefined;
  readonly onSupplySwitchAvailability?: ((id: string, available: boolean) => void) | undefined;
  readonly onRegulatedPowerSupplyChange?:
    | ((patch: {
        readonly voltageSetpointVolt?: number;
        readonly currentLimitAmp?: number;
        readonly outputEnabled?: boolean;
      }) => void)
    | undefined;
  readonly onSignalGeneratorChange?:
    | ((patch: {
        readonly waveform?: 'sine' | 'square' | 'triangle';
        readonly frequencyHz?: number;
        readonly amplitudeVpp?: number;
        readonly dcOffsetVolt?: number;
        readonly outputEnabled?: boolean;
      }) => void)
    | undefined;
}

const ownerSvgSourceCache = new Map<string, Promise<string>>();
const failedOwnerSvgAssets = new Set<string>();
const OWNER_SVG_ATTEMPTS = 3;
const OWNER_SVG_TIMEOUT_MS = 2_500;

async function fetchOwnerSvgText(asset: string, reload: boolean): Promise<string> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('Owner SVG request timed out'));
    }, OWNER_SVG_TIMEOUT_MS);
  });
  try {
    const source = await Promise.race([
      fetch(asset, { cache: reload ? 'reload' : 'force-cache', signal: controller.signal }).then(
        async (response) => {
          if (!response.ok) throw new Error(`Owner SVG request failed: ${response.status}`);
          return response.text();
        },
      ),
      expired,
    ]);
    const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
    if (
      parsed.documentElement.localName !== 'svg' ||
      parsed.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg' ||
      parsed.querySelector('parsererror')
    ) {
      throw new Error('Owner SVG response is not valid SVG');
    }
    return source;
  } finally {
    clearTimeout(timeout);
  }
}

export function ownerSvgSource(asset: string): Promise<string> {
  const cached = ownerSvgSourceCache.get(asset);
  if (cached) return cached;
  const reload = failedOwnerSvgAssets.has(asset);
  const pending = (async () => {
    for (let attempt = 0; attempt < OWNER_SVG_ATTEMPTS; attempt += 1) {
      try {
        const source = await fetchOwnerSvgText(asset, reload || attempt > 0);
        failedOwnerSvgAssets.delete(asset);
        return source;
      } catch (error) {
        if (attempt + 1 === OWNER_SVG_ATTEMPTS) throw error;
        await new Promise<void>((resolve) =>
          setTimeout(resolve, 200 * 2 ** attempt + Math.random() * 200),
        );
      }
    }
    throw new Error('Owner SVG recovery exhausted');
  })();
  ownerSvgSourceCache.set(asset, pending);
  void pending.catch(() => {
    if (ownerSvgSourceCache.get(asset) === pending) ownerSvgSourceCache.delete(asset);
    failedOwnerSvgAssets.add(asset);
  });
  return pending;
}

function useOwnerSvgSource(asset: string): {
  readonly source: string | null;
  readonly failed: boolean;
} {
  const [loaded, setLoaded] = useState<{
    readonly asset: string;
    readonly source: string | null;
    readonly failed: boolean;
  }>({ asset, source: null, failed: false });
  useEffect(() => {
    let active = true;
    const load = async (): Promise<boolean> => {
      setLoaded({ asset, source: null, failed: false });
      try {
        const source = await ownerSvgSource(asset);
        if (active) setLoaded({ asset, source, failed: false });
        return true;
      } catch {
        if (active) setLoaded({ asset, source: null, failed: true });
        return false;
      }
    };
    const recovery = subscribeSharedQuietAssetRecovery(
      `svg:${asset}`,
      async () => {
        try {
          await ownerSvgSource(asset);
          return true;
        } catch {
          return false;
        }
      },
      () => {
        void ownerSvgSource(asset)
          .then((source) => {
            if (active) setLoaded({ asset, source, failed: false });
          })
          .catch(() => {
            if (active) setLoaded({ asset, source: null, failed: true });
          });
      },
      asset,
    );
    const start = (): void => {
      if (recovery.permanent()) return;
      void load().then((ready) => {
        if (!active) return;
        if (ready) recovery.recovered();
        else recovery.failed();
      });
    };
    const retry = (): void => {
      if (failedOwnerSvgAssets.has(asset)) start();
    };
    const retryWhenVisible = (): void => {
      if (!document.hidden) retry();
    };
    // A late catalog or stage mount shares the exhausted fetch cycle. Join an
    // in-flight recovery normally, or start fresh after the last unmount.
    if (
      recovery.hasFailedConsumer() &&
      failedOwnerSvgAssets.has(asset) &&
      !ownerSvgSourceCache.has(asset)
    ) {
      setLoaded({ asset, source: null, failed: true });
      recovery.failed();
    } else start();
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    document.addEventListener('visibilitychange', retryWhenVisible);
    return () => {
      active = false;
      recovery.cancel();
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      document.removeEventListener('visibilitychange', retryWhenVisible);
    };
  }, [asset]);
  return loaded.asset === asset
    ? { source: loaded.source, failed: loaded.failed }
    : { source: null, failed: false };
}

function OwnerAssetErrorBadge({
  width,
  height,
  testId,
}: {
  readonly width: number;
  readonly height: number;
  readonly testId: 'owner-svg-error' | 'owner-image-error';
}): JSX.Element {
  const badgeWidth = Math.min(width, 132);
  const badgeHeight = Math.min(height, 22);
  const label = width >= 120 ? 'Ошибка изображения' : width >= 48 ? 'Ошибка' : '!';
  return (
    <g
      role="status"
      aria-label="Изображение детали не загрузилось"
      data-testid={testId}
      pointerEvents="none"
    >
      <rect width={badgeWidth} height={badgeHeight} rx="3" fill="#9f1d1d" />
      <text
        x={badgeWidth / 2}
        y={badgeHeight / 2}
        dominantBaseline="central"
        textAnchor="middle"
        fill="white"
        fontSize={label === 'Ошибка изображения' ? 11 : 12}
        fontWeight="700"
      >
        {label}
      </text>
    </g>
  );
}

function OwnerSvgFallback({
  asset,
  width,
  height,
  failed,
  sourceAvailable,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly failed: boolean;
  readonly sourceAvailable: boolean;
}): JSX.Element {
  return (
    <g pointerEvents="none">
      <image
        href={asset}
        width={width}
        height={height}
        data-owner-svg-status={failed ? 'failed' : sourceAvailable ? 'unavailable' : 'loading'}
      />
      {failed && <OwnerAssetErrorBadge width={width} height={height} testId="owner-svg-error" />}
    </g>
  );
}

const recoveredOwnerImages = new Map<string, Promise<string>>();
const failedOwnerImages = new Set<string>();
const ownerImageCycles = new Map<string, number>();

function isCurrentOwnerImageHref(asset: string, href: string): boolean {
  return (
    Number(new URL(href, document.baseURI).searchParams.get('asa-image-cycle')) ===
    ownerImageCycles.get(asset)
  );
}

function recoverOwnerImage(asset: string): Promise<string> {
  const cached = recoveredOwnerImages.get(asset);
  if (cached) return cached;
  const cycle = (ownerImageCycles.get(asset) ?? 0) + 1;
  ownerImageCycles.set(asset, cycle);
  const pending = (async () => {
    for (let attempt = 0; attempt < OWNER_SVG_ATTEMPTS; attempt += 1) {
      try {
        const href = await new Promise<string>((resolve, reject) => {
          const url = new URL(asset, document.baseURI);
          url.searchParams.set('asa-image-retry', String(attempt));
          url.searchParams.set('asa-image-cycle', String(cycle));
          const image = new Image();
          let settled = false;
          const finish = (completed: () => void): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            image.onload = null;
            image.onerror = null;
            completed();
          };
          const timeout = setTimeout(
            () => finish(() => reject(new Error('Owner image timed out'))),
            OWNER_SVG_TIMEOUT_MS,
          );
          image.onload = () =>
            finish(() =>
              image.naturalWidth > 0 && image.naturalHeight > 0
                ? resolve(url.href)
                : reject(new Error('Owner image has no dimensions')),
            );
          image.onerror = () => finish(() => reject(new Error('Owner image failed')));
          image.src = url.href;
        });
        failedOwnerImages.delete(asset);
        return href;
      } catch (error) {
        if (attempt + 1 === OWNER_SVG_ATTEMPTS) throw error;
        await new Promise<void>((resolve) =>
          setTimeout(resolve, 200 * 2 ** attempt + Math.random() * 200),
        );
      }
    }
    throw new Error('Owner image recovery exhausted');
  })();
  recoveredOwnerImages.set(asset, pending);
  void pending.catch(() => {
    if (recoveredOwnerImages.get(asset) === pending) recoveredOwnerImages.delete(asset);
    failedOwnerImages.add(asset);
  });
  return pending;
}

function useOwnerImageHref(
  asset: string,
  managed = false,
): {
  readonly href: string;
  readonly mountHref: (element: SVGImageElement | null) => void;
  readonly failed: boolean;
  readonly onError: () => void;
  readonly onLoad: () => void;
} {
  const [loaded, setLoaded] = useState({ asset, href: asset, failed: false });
  const current = useRef(loaded);
  current.current = loaded;
  const handlers = useRef<{ asset: string; error: () => void; load: () => void } | null>(null);
  const earlyEvent = useRef<{ asset: string; kind: 'error' | 'load' } | null>(null);
  useEffect(() => {
    let active = true;
    if (managed) return;
    const existingRecovery = recoveredOwnerImages.get(asset);
    const existingCycle = ownerImageCycles.get(asset);
    let ownEventReceived = false;
    let observerFailed = false;
    let pending: Promise<boolean> | null = null;
    const load = (): Promise<boolean> => {
      if (pending) return pending;
      setLoaded({ asset, href: asset, failed: false });
      pending = recoverOwnerImage(asset)
        .then((href) => {
          if (active && isCurrentOwnerImageHref(asset, href))
            setLoaded({ asset, href, failed: false });
          return true;
        })
        .catch(() => {
          if (active) setLoaded({ asset, href: asset, failed: true });
          return false;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    };
    const recovery = subscribeSharedQuietAssetRecovery(
      `image:${asset}`,
      async () => {
        try {
          await recoverOwnerImage(asset);
          // A preflight Image is not proof that the mounted SVG <image> decoded.
          // Its onLoad is the success signal; onError keeps the finite budget.
          return 'pending';
        } catch {
          return false;
        }
      },
      () => {
        void recoverOwnerImage(asset)
          .then((href) => {
            if (active && isCurrentOwnerImageHref(asset, href))
              setLoaded({ asset, href, failed: false });
          })
          .catch(() => {
            if (active) setLoaded({ asset, href: asset, failed: true });
          });
      },
      asset,
    );
    const start = (): void => {
      if (recovery.permanent()) return;
      void load().then((ready) => {
        if (active && !ready) recovery.failed();
      });
    };
    const recover = (): void => {
      if (!active || pending) return;
      if (recovery.permanent()) {
        // A late mounted image still owns its error indication after shared
        // recovery stops. Publish the error without starting another request.
        setLoaded({
          asset,
          href: current.current.asset === asset ? current.current.href : asset,
          failed: true,
        });
        return;
      }
      if (
        current.current.asset === asset &&
        current.current.failed &&
        failedOwnerImages.has(asset) &&
        !observerFailed
      )
        return;
      if (
        current.current.asset === asset &&
        current.current.href !== asset &&
        !failedOwnerImages.has(asset)
      ) {
        // The validated retry URL failed in this mounted SVG image consumer.
        recoveredOwnerImages.delete(asset);
        failedOwnerImages.add(asset);
        setLoaded({ asset, href: current.current.href, failed: true });
        recovery.failed();
        return;
      }
      start();
    };
    const mountedHandlers = {
      asset,
      error: () => {
        ownEventReceived = true;
        recover();
        observerFailed = false;
      },
      load: () => {
        ownEventReceived = true;
        if (active && current.current.asset === asset) {
          if (observerFailed) {
            observerFailed = false;
            setLoaded({ ...current.current, failed: false });
          }
          recovery.recovered();
        }
      },
    };
    handlers.current = mountedHandlers;
    // The native SVG image can notify before passive lifecycle setup. Replay
    // only this resource's latest event; a newer resource owns its own event.
    if (earlyEvent.current?.asset === asset) {
      const kind = earlyEvent.current.kind;
      earlyEvent.current = null;
      mountedHandlers[kind]();
    }
    // A late same-asset consumer may never receive its own native error.
    // Observe only work already started elsewhere; native events own newer proof.
    const observeExistingFailure = (): void => {
      if (
        active &&
        !ownEventReceived &&
        ownerImageCycles.get(asset) === existingCycle &&
        failedOwnerImages.has(asset)
      ) {
        observerFailed = true;
        setLoaded({ asset, href: asset, failed: true });
      }
    };
    if (existingRecovery) void existingRecovery.catch(observeExistingFailure);
    else observeExistingFailure();
    const retry = (): void => {
      if (failedOwnerImages.has(asset)) start();
    };
    const retryWhenVisible = (): void => {
      if (!document.hidden) retry();
    };
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    document.addEventListener('visibilitychange', retryWhenVisible);
    return () => {
      active = false;
      recovery.cancel();
      if (handlers.current === mountedHandlers) handlers.current = null;
      if (earlyEvent.current?.asset === asset) earlyEvent.current = null;
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      document.removeEventListener('visibilitychange', retryWhenVisible);
    };
  }, [asset, managed]);
  const notify = (kind: 'error' | 'load'): void => {
    if (handlers.current?.asset === asset) handlers.current[kind]();
    else earlyEvent.current = { asset, kind };
  };
  const href = loaded.asset === asset ? loaded.href : asset;
  const mountHref = useCallback(
    (element: SVGImageElement | null) => {
      // A detached SVG image can fail before its error reaches the React root.
      if (element && element.getAttribute('href') !== href) element.setAttribute('href', href);
    },
    [href],
  );
  return {
    href,
    mountHref,
    failed: loaded.asset === asset && loaded.failed,
    onError: () => notify('error'),
    onLoad: () => notify('load'),
  };
}

interface MountedLedBindingState {
  readonly element: SVGImageElement;
  readonly asset: string;
  readonly href: string;
  readonly bindingRevision: number;
  readonly loaded: boolean;
  readonly failed: boolean;
}

/**
 * Owns one mounted body image. Resource warmup and selection copies cannot
 * produce a lease. The binding key also rejects a callback retained from an
 * earlier A -> B -> A render of the same native element.
 */
export function createMountedLedAssetBinding(changed: () => void) {
  let element: SVGImageElement | null = null;
  let asset = '';
  let href = '';
  let key: object | null = null;
  let revision = 0;
  let loaded = false;
  let failed = false;
  let observer: MutationObserver | null = null;
  const currentHref = () => element?.getAttribute('href') ?? '';
  const observeMutations = (records: readonly MutationRecord[]) => {
    if (!records.some((record) => record.target === element && record.oldValue !== currentHref()))
      return;
    revision++;
    loaded = false;
    failed = false;
    changed();
  };
  const flushMutations = () => {
    if (observer) observeMutations(observer.takeRecords());
  };
  const connected = () => !!element?.isConnected && currentHref() === href;
  return {
    bind(next: SVGImageElement | null, nextAsset: string, nextHref: string, nextKey: object) {
      // React may run an older ref cleanup after a replacement has attached.
      if (next === null && key !== nextKey) return;
      if (next === element && nextAsset === asset && nextHref === href && nextKey === key) return;
      observer?.disconnect();
      observer = null;
      revision++;
      element = next;
      asset = nextAsset;
      href = nextHref;
      key = nextKey;
      loaded = false;
      failed = false;
      if (element) {
        observer = new MutationObserver(observeMutations);
        observer.observe(element, {
          attributes: true,
          attributeFilter: ['href', 'xlink:href'],
          attributeOldValue: true,
        });
      }
      changed();
    },
    native(
      kind: 'load' | 'error',
      event: Pick<Event, 'target' | 'isTrusted'>,
      expectedKey: object,
    ) {
      flushMutations();
      if (expectedKey !== key || !event.isTrusted || event.target !== element || !connected())
        return false;
      if (kind === 'error') {
        revision++;
        loaded = false;
        failed = true;
        changed();
      } else if (!loaded || failed) {
        loaded = true;
        failed = false;
        changed();
      }
      return true;
    },
    state(): MountedLedBindingState | null {
      flushMutations();
      return element
        ? { element, asset, href, bindingRevision: revision, loaded: loaded && connected(), failed }
        : null;
    },
    lease(
      request: LedAssetPreparation,
      componentId: string,
      requestIsCurrent: () => boolean,
      isResident?: (asset: string) => boolean,
    ): LedAssetReadiness | null {
      flushMutations();
      if (!element || !loaded || failed || asset !== request.asset || !connected()) return null;
      const leasedElement = element;
      const leasedHref = href;
      const leasedRevision = revision;
      const isCurrent = () => {
        flushMutations();
        return (
          element === leasedElement &&
          revision === leasedRevision &&
          asset === request.asset &&
          href === leasedHref &&
          loaded &&
          !failed &&
          connected() &&
          requestIsCurrent()
        );
      };
      return {
        ...request,
        componentId,
        href: leasedHref,
        element: leasedElement,
        bindingRevision: leasedRevision,
        status: 'ready',
        isResident,
        isCurrent,
        isActive: () =>
          isCurrent() &&
          leasedElement.parentElement?.querySelector('.workbench-led-asset') === leasedElement &&
          leasedElement.getAttribute('data-led-asset-active') === 'true' &&
          leasedElement.getAttribute('data-led-asset-token') === request.token &&
          leasedElement.style.opacity === '1',
      };
    },
  };
}

type MountedLedAssetBinding = ReturnType<typeof createMountedLedAssetBinding>;
type OwnerLedImageGeometry = {
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly transform: string | undefined;
  readonly preserveAspectRatio: string;
};

// The mounted binding owns its recovery state. A new frame token only affects
// the active image. Keep the other slots mounted without reconciling them.
const OwnerLedAssetSlot = memo(function OwnerLedAssetSlot({
  slot,
  asset,
  active,
  reportFailure,
  token,
  register,
  ...geometry
}: OwnerLedImageGeometry & {
  readonly slot: number;
  readonly asset: string;
  readonly active: boolean;
  readonly reportFailure: boolean;
  readonly token: string | undefined;
  readonly register: (slot: number, binding: MountedLedAssetBinding) => void;
}) {
  const ownerImage = useOwnerImageHref(asset);
  const binding: MountedLedAssetBinding = useMemo(
    () => createMountedLedAssetBinding(() => register(slot, binding)),
    [register, slot],
  );
  const bindingKey = useMemo(() => ({}), [asset, ownerImage.href]);
  const bind = useCallback(
    (element: SVGImageElement | null) => binding.bind(element, asset, ownerImage.href, bindingKey),
    [asset, binding, bindingKey, ownerImage.href],
  );
  return (
    <>
      <image
        {...geometry}
        ref={bind}
        className="workbench-led-asset"
        href={ownerImage.href}
        style={{ opacity: active ? 1 : 0 }}
        data-led-asset-active={active ? 'true' : 'false'}
        data-led-asset-token={active ? token : undefined}
        data-owner-image-status={ownerImage.failed ? 'failed' : undefined}
        aria-hidden={!active}
        onLoad={(event) => {
          if (binding.native('load', event.nativeEvent, bindingKey)) ownerImage.onLoad();
        }}
        onError={(event) => {
          if (binding.native('error', event.nativeEvent, bindingKey)) ownerImage.onError();
        }}
        pointerEvents="none"
      />
      {ownerImage.failed && reportFailure && (
        <OwnerAssetErrorBadge
          width={geometry.width}
          height={geometry.height}
          testId="owner-image-error"
        />
      )}
    </>
  );
});

// Frame ownership changes independently of the LED's visible brightness.
// Only the mounted images need to reconcile preparation and rollback tokens.
export const LedBodyRequests = createContext<{
  prepared: LedAssetPreparation | undefined;
  committed: LedAssetReadiness | undefined;
  rollback: LedAssetReadiness | undefined;
} | null>(null);

/** At most OFF + current + pending. A promoted node keeps its exact href. */
function OwnerPreparedLedImage({
  asset,
  offAsset,
  componentId,
  running,
  prepared: fallbackPreparation,
  committed: fallbackCommitted,
  rollback: fallbackRollback,
  onReadiness,
  ...geometry
}: OwnerLedImageGeometry & {
  readonly asset: string;
  readonly offAsset: string;
  readonly componentId: string;
  readonly running: boolean;
  readonly prepared: LedAssetPreparation | undefined;
  readonly committed: LedAssetReadiness | undefined;
  readonly rollback: LedAssetReadiness | undefined;
  readonly onReadiness: (event: LedAssetReadiness) => void;
}) {
  const { prepared, committed, rollback } = useContext(LedBodyRequests) ?? {
    prepared: fallbackPreparation,
    committed: fallbackCommitted,
    rollback: fallbackRollback,
  };
  const [slots, setSlots] = useState<readonly { id: number; asset: string }[]>([
    { id: 0, asset: offAsset },
  ]);
  const bindings = useRef(new Map<number, MountedLedAssetBinding>());
  const issued = useRef(new Map<string, LedAssetReadiness>());
  const reportedErrors = useRef(new Map<string, { element: SVGImageElement; revision: number }>());
  const current = useRef({ prepared, committed, rollback, running, componentId, onReadiness });
  const publish = useRef<() => void>(() => {});
  const publicationQueued = useRef(false);
  const publishing = useRef(false);
  const lastActive = useRef(0);
  const register = useCallback((slot: number, binding: MountedLedAssetBinding) => {
    bindings.current.set(slot, binding);
    // A lease may synchronously flush a pending href mutation during render.
    // Notify the host afterwards, never by setting its state from that render.
    if (publicationQueued.current) return;
    publicationQueued.current = true;
    queueMicrotask(() => {
      publicationQueued.current = false;
      publish.current();
    });
  }, []);
  const offReady = useCallback(() => {
    const state = bindings.current.get(0)?.state();
    return state?.asset === offAsset && state.loaded && !state.failed;
  }, [offAsset]);
  const isResident = useCallback((requested: string) => {
    // Read the bounded mounted pool directly. state() flushes intervening href
    // mutations and rejects disconnected nodes, even after an A → B → A change.
    for (const binding of bindings.current.values()) {
      const state = binding.state();
      if (state?.asset === requested && state.loaded && !state.failed) return true;
    }
    return false;
  }, []);
  const requestIsCurrent = useCallback(
    (request: LedAssetPreparation, owner: string, binding: MountedLedAssetBinding) => {
      const live = current.current;
      return (
        live.running &&
        (live.prepared !== undefined || live.committed !== undefined) &&
        live.componentId === owner &&
        // The binding just checked its own live node, href, load and revision.
        // Only a different slot needs a second read for the fallback image.
        ((request.asset === offAsset && bindings.current.get(0) === binding) || offReady()) &&
        [live.prepared, live.committed, live.rollback].some(
          (candidate) => candidate?.token === request.token && candidate.asset === request.asset,
        )
      );
    },
    [offAsset, offReady],
  );
  // A mounted owner can issue a fresh lease without a preparation render.
  // Never reuse a previous token or keep a provisional request past layout.
  const issue = useCallback(
    function issue(
      request: LedAssetPreparation,
      binding: MountedLedAssetBinding,
      pending?: { owner: typeof current.current | null },
    ): LedAssetReadiness | null {
      const bound = binding.lease(
        request,
        componentId,
        () =>
          issued.current.get(request.token) === lease &&
          (requestIsCurrent(request, componentId, binding) ||
            (pending?.owner === current.current && offReady())),
        isResident,
      );
      if (!bound) return null;
      const lease: LedAssetReadiness = {
        ...bound,
        reserve(next) {
          const owner = current.current;
          if (owner.committed !== lease || issued.current.has(next.token) || !lease.isCurrent())
            return null;
          const slot = [...bindings.current.values()].find((b) => b.state()?.asset === next.asset);
          if (!slot) return null;
          const reservation: { owner: typeof current.current | null } = { owner };
          const fresh = issue(next, slot, reservation);
          if (!fresh) return null;
          return {
            lease: fresh,
            finish() {
              reservation.owner = null;
              if (issued.current.get(next.token) === fresh && !fresh.isCurrent())
                issued.current.delete(next.token);
            },
          };
        },
      };
      issued.current.set(request.token, lease);
      if (lease.isCurrent()) return lease;
      issued.current.delete(request.token);
      return null;
    },
    [componentId, isResident, offReady, requestIsCurrent],
  );
  const currentLeaseSlot = (lease: LedAssetReadiness | undefined): number | undefined => {
    const issuedLease = lease ? issued.current.get(lease.token) : undefined;
    if (
      !running ||
      !lease ||
      lease.status !== 'ready' ||
      lease.componentId !== componentId ||
      !issuedLease ||
      issuedLease.element !== lease.element ||
      issuedLease.bindingRevision !== lease.bindingRevision ||
      issuedLease.href !== lease.href ||
      !issuedLease.isCurrent() ||
      (issuedLease !== lease && !lease.isCurrent())
    )
      return undefined;
    return slots.find((slot) => {
      if (slot.asset !== lease.asset) return false;
      const state = bindings.current.get(slot.id)?.state();
      return (
        state?.asset === lease.asset &&
        state.element === lease.element &&
        state.href === lease.href &&
        state.bindingRevision === lease.bindingRevision &&
        state.loaded &&
        !state.failed
      );
    })?.id;
  };
  const targetSlot = committed?.asset === asset ? currentLeaseSlot(committed) : undefined;
  const rollbackSlot = currentLeaseSlot(rollback);
  const previewSlot = !running ? slots.find((slot) => slot.asset === asset)?.id : undefined;
  // Clearing the committed token is an explicit Stop/Reset/source cancellation.
  // The host retains the previous lease until its layout ACK. If a proposed
  // node becomes invalid after render selected it, rollback can still select
  // the previous exact node; the renderer never decides that an ACK occurred.
  // A stopped editor may preview a configured fault, always at zero brightness.
  // This does not issue a simulation lease or replace the resident OFF resource.
  const active = !running
    ? (previewSlot ?? 0)
    : !committed
      ? 0
      : (targetSlot ?? lastActive.current);
  const activeToken = running && targetSlot !== undefined ? committed?.token : undefined;
  // A preflight guess has no timed observation behind it. Keep its native
  // failure for recovery, and report it if a confirmed frame needs that asset.
  const requiredAsset = running
    ? prepared?.token.startsWith('preflight:')
      ? undefined
      : prepared?.asset
    : asset;

  useLayoutEffect(() => {
    current.current = { prepared, committed, rollback, running, componentId, onReadiness };
    if (targetSlot !== undefined || !running || !committed)
      lastActive.current = running ? active : 0;
    publish.current = () => {
      if (publishing.current) return;
      publishing.current = true;
      try {
        const live = current.current;
        const relevant = live.running
          ? [live.prepared, live.committed, live.rollback].filter(
              (request): request is LedAssetPreparation => request !== undefined,
            )
          : [];
        for (const token of reportedErrors.current.keys())
          if (!relevant.some((request) => request.token === token))
            reportedErrors.current.delete(token);
        let preparedReady = false;
        let invalidated = false;
        for (const [token, previous] of issued.current) {
          if (
            !relevant.some(
              (request) => request.token === token && request.asset === previous.asset,
            ) ||
            !previous.isCurrent()
          ) {
            issued.current.delete(token);
            invalidated = true;
            live.onReadiness({
              ...previous,
              status: 'invalidated',
              isCurrent: () => false,
              isActive: () => false,
            });
          } else if (live.prepared?.token === token && live.prepared.asset === previous.asset) {
            preparedReady = true;
          }
        }
        // Reuse only this synchronous check. An invalidation callback may have
        // changed the DOM, so in that case go through the full lookup again.
        if (!live.prepared || !live.running || (preparedReady && !invalidated)) return;
        const request = live.prepared;
        let binding: MountedLedAssetBinding | undefined;
        let state: MountedLedBindingState | undefined;
        for (const candidate of bindings.current.values()) {
          const value = candidate.state();
          if (value?.asset !== request.asset) continue;
          binding = candidate;
          state = value;
          break;
        }
        if (!binding || !state) return;
        if (state.failed) {
          const previous = reportedErrors.current.get(request.token);
          if (previous?.element === state.element && previous.revision === state.bindingRevision)
            return;
          reportedErrors.current.set(request.token, {
            element: state.element,
            revision: state.bindingRevision,
          });
          live.onReadiness({
            ...request,
            componentId: live.componentId,
            href: state.href,
            element: state.element,
            bindingRevision: state.bindingRevision,
            status: 'error',
            isCurrent: () => false,
            isActive: () => false,
          });
          return;
        }
        if (!offReady()) return;
        const previous = issued.current.get(request.token);
        if (
          previous?.element === state.element &&
          previous.bindingRevision === state.bindingRevision &&
          previous.isCurrent()
        )
          return;
        const lease = issue(request, binding);
        if (!lease) return;
        reportedErrors.current.delete(request.token);
        live.onReadiness(lease);
      } finally {
        publishing.current = false;
      }
    };
    const requestedAsset = running ? prepared?.asset : asset;
    if (requestedAsset !== undefined && !slots.some((slot) => slot.asset === requestedAsset)) {
      const reusable = slots.find(
        (slot) => slot.id !== 0 && slot.id !== active && slot.id !== rollbackSlot,
      );
      if (reusable) {
        setSlots(
          slots.map((slot) =>
            slot.id === reusable.id ? { ...slot, asset: requestedAsset } : slot,
          ),
        );
      } else if (slots.length < 3) {
        setSlots([...slots, { id: slots.length, asset: requestedAsset }]);
      }
    }
    publish.current();
  }, [
    active,
    asset,
    committed,
    componentId,
    issue,
    offReady,
    onReadiness,
    prepared,
    rollback,
    rollbackSlot,
    running,
    slots,
    targetSlot,
  ]);

  useLayoutEffect(
    () => () => {
      publish.current = () => {};
      for (const previous of issued.current.values())
        current.current.onReadiness({
          ...previous,
          status: 'invalidated',
          isCurrent: () => false,
          isActive: () => false,
        });
      issued.current.clear();
      reportedErrors.current.clear();
      current.current = {
        ...current.current,
        running: false,
        prepared: undefined,
        committed: undefined,
        rollback: undefined,
      };
    },
    [],
  );

  return (
    <g className="workbench-led-assets">
      {[...slots]
        .sort((left, right) => Number(right.id === active) - Number(left.id === active))
        .map((slot) => (
          <OwnerLedAssetSlot
            key={slot.id}
            slot={slot.id}
            asset={slot.asset}
            active={slot.id === active}
            reportFailure={
              slot.id === 0 ||
              slot.id === active ||
              slot.asset === requiredAsset ||
              (running && (slot.asset === committed?.asset || slot.asset === rollback?.asset))
            }
            token={slot.id === active ? activeToken : undefined}
            register={register}
            {...geometry}
          />
        ))}
    </g>
  );
}

function OwnerMultimeterVisual({
  asset,
  width,
  height,
  measurementMode,
  displayValue,
  measuredValue,
  onModeChange,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly measurementMode: MultimeterVisualMode;
  readonly displayValue: string;
  readonly measuredValue: number | undefined;
  readonly onModeChange?: ((mode: 'dc-voltage' | 'dc-current' | 'resistance') => void) | undefined;
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const markup = useMemo(
    () => (ownerSvg ? multimeterRuntimeMarkup(ownerSvg, measurementMode, '') : ''),
    [measurementMode, ownerSvg],
  );
  if (!markup) {
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  }
  return (
    <svg
      className="workbench-multimeter-runtime"
      data-testid="multimeter-runtime-display"
      data-measurement-mode={
        measurementMode === 'current'
          ? 'dc-current'
          : measurementMode === 'resistance'
            ? 'resistance'
            : 'dc-voltage'
      }
      data-measured-value={measuredValue}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 474 247"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="all"
      onPointerDown={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('.workbench-multimeter-mode-current')) {
          event.preventDefault();
          event.stopPropagation();
          onModeChange?.('dc-current');
        } else if (target.closest('.workbench-multimeter-mode-voltage')) {
          event.preventDefault();
          event.stopPropagation();
          onModeChange?.('dc-voltage');
        } else if (target.closest('.workbench-multimeter-mode-resistance')) {
          event.preventDefault();
          event.stopPropagation();
          onModeChange?.('resistance');
        }
      }}
    >
      <g dangerouslySetInnerHTML={{ __html: markup }} />
      {displayValue ? (
        <text
          className="workbench-multimeter-reading"
          style={instrumentReadoutStyle}
          x="218.5"
          y="108"
          fontSize="58"
          textAnchor="middle"
          dominantBaseline="central"
        >
          {displayValue}
        </text>
      ) : null}
    </svg>
  );
}

function OwnerPiezoVisual({
  asset,
  width,
  height,
  viewBox,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly viewBox: CatalogEntry['viewBox'];
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const markup = useMemo(() => (ownerSvg ? piezoRuntimeMarkup(ownerSvg) : ''), [ownerSvg]);
  if (!markup)
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  return (
    <svg
      className="workbench-piezo-owner-runtime"
      data-testid="piezo-owner-runtime"
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`}
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

function knobPointerRatio(
  event: ReactPointerEvent<SVGSVGElement>,
  centerX: number,
  centerY: number,
): number | null {
  const matrix = event.currentTarget.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  let angle = (Math.atan2(point.y - centerY, point.x - centerX) * 180) / Math.PI;
  if (angle < 0) angle += 360;
  let arcAngle = angle;
  if (angle <= 45) arcAngle = angle + 360;
  else if (angle < 135) arcAngle = angle < 90 ? 405 : 135;
  return (arcAngle - 135) / 270;
}
function regulatedSupplyValueFromPointer(
  event: ReactPointerEvent<SVGSVGElement>,
  centerY: number,
  maximum: number,
): number | null {
  const ratio = knobPointerRatio(event, 234, centerY);
  return ratio === null ? null : Math.min(maximum, Math.max(0, ratio * maximum));
}
function stopKnobEvent(event: ReactPointerEvent<SVGSVGElement>): void {
  event.preventDefault();
  event.stopPropagation();
}
function knobDragHandlers<T extends string>(
  knob: T | null,
  setKnob: (knob: T | null) => void,
  update: (event: ReactPointerEvent<SVGSVGElement>, knob: T) => void,
  supply: boolean,
) {
  return {
    onPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => {
      if (!knob) return;
      update(event, knob);
      if (supply) {
        stopKnobEvent(event);
      }
    },
    onPointerUp: (event: ReactPointerEvent<SVGSVGElement>) => {
      if (!knob) return;
      if (!supply) setKnob(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      if (supply) {
        setKnob(null);
        stopKnobEvent(event);
      }
    },
    onPointerCancel: () => setKnob(null),
  };
}

function instrumentPointerDown<T extends string>(
  event: ReactPointerEvent<SVGSVGElement>,
  prefix: string | Record<string, string>,
  power: string,
  onChange:
    | ((patch: { outputEnabled?: boolean; waveform?: 'square' | 'sine' | 'triangle' }) => void)
    | undefined,
  outputEnabled: boolean,
  waveforms: boolean,
  knobs: readonly T[],
  setKnob: (knob: T | null) => void,
  update: (event: ReactPointerEvent<SVGSVGElement>, knob: T) => void,
): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const matches = (kind: string) =>
    target.closest(typeof prefix === 'string' ? prefix + kind : prefix[kind]!);
  if (matches(power)) onChange?.({ outputEnabled: !outputEnabled });
  else {
    const waveform = waveforms
      ? (['square', 'sine', 'triangle'] as const).find(matches)
      : undefined;
    if (waveform) onChange?.({ waveform });
    else {
      const knob = knobs.find((kind) => matches(kind + (waveforms ? '' : '-knob')));
      if (!knob) return;
      setKnob(knob);
      event.currentTarget.setPointerCapture(event.pointerId);
      update(event, knob);
    }
  }
  stopKnobEvent(event);
}

function OwnerRegulatedPowerSupplyVisual({
  asset,
  width,
  height,
  component,
  result,
  simulationRunning,
  onChange,
  onSwitchAvailability,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly component: SchematicComponent;
  readonly result?: ComponentResult | undefined;
  readonly simulationRunning: boolean;
  readonly onChange?: Props['onRegulatedPowerSupplyChange'];
  readonly onSwitchAvailability?: Props['onSupplySwitchAvailability'];
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const [draggingKnob, setDraggingKnob] = useState<'voltage' | 'current' | null>(null);
  const properties = component.stateProperties ?? {};
  const voltageSetpointVolt = Math.min(
    30,
    Math.max(0, Number(properties['voltageSetpointVolt'] ?? component.value ?? 5)),
  );
  const currentLimitAmp = Math.min(5, Math.max(0, Number(properties['currentLimitAmp'] ?? 1)));
  const outputEnabled =
    typeof properties['outputEnabled'] === 'boolean'
      ? properties['outputEnabled']
      : component.state === true;
  const mode = simulationRunning
    ? (result?.regulationMode ?? (outputEnabled ? 'cv' : 'off'))
    : 'off';
  // A bench supply keeps both set-point displays readable before a load is
  // attached and while the output is disabled. Once the live output is on,
  // the same LCD openings switch to the calculated terminal values.
  const voltageDisplay = `${Number(
    simulationRunning && outputEnabled
      ? (result?.voltageDrop ?? voltageSetpointVolt)
      : voltageSetpointVolt,
  ).toFixed(2)} V`;
  const currentDisplay = `${Math.abs(
    Number(simulationRunning && outputEnabled ? (result?.current ?? 0) : currentLimitAmp),
  ).toFixed(3)} A`;
  const markup = useMemo(
    () =>
      ownerSvg
        ? regulatedPowerSupplyRuntimeMarkup(ownerSvg, {
            voltageSetpointVolt,
            currentLimitAmp,
            outputEnabled,
            mode,
            voltageDisplay,
            currentDisplay,
          })
        : '',
    [
      currentDisplay,
      currentLimitAmp,
      mode,
      outputEnabled,
      ownerSvg,
      voltageDisplay,
      voltageSetpointVolt,
    ],
  );
  const runtimeRef = useRef<SVGSVGElement>(null);
  const hasLiveMarkup = Boolean(markup);
  useLayoutEffect(() => {
    const runtime = runtimeRef.current;
    const track = runtime?.querySelector<SVGRectElement>(
      'rect.workbench-regulated-supply-power-switch:not(.workbench-regulated-supply-power-slider)',
    );
    const available = Boolean(
      hasLiveMarkup &&
      runtime?.isConnected &&
      track &&
      runtime.getAttribute('viewBox') === '0 0 294 237' &&
      !track.hasAttribute('transform') &&
      [
        ['x', 14],
        ['y', 202],
        ['width', 67],
        ['height', 26],
        ['rx', 13],
      ].every(([name, value]) => Number(track.getAttribute(String(name))) === value),
    );
    onSwitchAvailability?.(component.id, available);
    return () => onSwitchAvailability?.(component.id, false);
  }, [component.id, hasLiveMarkup, ownerSvg, onSwitchAvailability]);
  const updateKnob = (
    event: ReactPointerEvent<SVGSVGElement>,
    knob: 'voltage' | 'current',
  ): void => {
    const value = regulatedSupplyValueFromPointer(
      event,
      knob === 'voltage' ? 53 : 145,
      knob === 'voltage' ? 30 : 5,
    );
    if (value === null) return;
    onChange?.(
      knob === 'voltage'
        ? { voltageSetpointVolt: Math.round(value * 10) / 10 }
        : { currentLimitAmp: Math.max(0, Math.round(value * 100) / 100) },
    );
  };
  if (!markup)
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  return (
    <svg
      ref={runtimeRef}
      className="workbench-regulated-supply-runtime"
      data-testid="regulated-power-supply-runtime"
      data-output-enabled={String(outputEnabled)}
      data-regulation-mode={mode}
      data-voltage-setpoint={voltageSetpointVolt}
      data-current-limit={currentLimitAmp}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 294 237"
      pointerEvents="all"
      onPointerDown={(event) =>
        instrumentPointerDown(
          event,
          {
            'power-switch': '.workbench-regulated-supply-power-switch',
            'voltage-knob': '.workbench-regulated-supply-voltage-knob',
            'current-knob': '.workbench-regulated-supply-current-knob',
          },
          'power-switch',
          onChange,
          outputEnabled,
          false,
          ['voltage', 'current'] as const,
          setDraggingKnob,
          updateKnob,
        )
      }
      {...knobDragHandlers(draggingKnob, setDraggingKnob, updateKnob, true)}
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

function signalGeneratorValueFromPointer(
  event: ReactPointerEvent<SVGSVGElement>,
  centerY: number,
  kind: 'frequency' | 'amplitude' | 'offset',
): number | null {
  const rawRatio = knobPointerRatio(event, 267, centerY);
  if (rawRatio === null) return null;
  const ratio = Math.min(1, Math.max(0, rawRatio));
  if (kind === 'frequency') return Number((10 ** (ratio * 6)).toPrecision(3));
  if (kind === 'amplitude') return Math.round(ratio * 200) / 20;
  return Math.round((ratio * 10 - 5) * 20) / 20;
}

function OwnerSignalGeneratorVisual({
  asset,
  width,
  height,
  component,
  onChange,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly component: SchematicComponent;
  readonly onChange?: Props['onSignalGeneratorChange'];
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const [draggingKnob, setDraggingKnob] = useState<'frequency' | 'amplitude' | 'offset' | null>(
    null,
  );
  const properties = component.stateProperties ?? {};
  const waveformValue = String(properties['waveform'] ?? 'sine');
  const waveform =
    waveformValue === 'square' || waveformValue === 'triangle' ? waveformValue : 'sine';
  const frequencyHz = Math.min(
    1_000_000,
    Math.max(1, Number(properties['frequencyHz'] ?? component.value ?? 1_000)),
  );
  const amplitudeVpp = Math.min(10, Math.max(0, Number(properties['amplitudeVpp'] ?? 5)));
  const dcOffsetVolt = Math.min(5, Math.max(-5, Number(properties['dcOffsetVolt'] ?? 0)));
  const outputEnabled =
    typeof properties['outputEnabled'] === 'boolean'
      ? properties['outputEnabled']
      : component.state === true;
  const markup = useMemo(
    () =>
      ownerSvg
        ? signalGeneratorRuntimeMarkup(ownerSvg, {
            waveform,
            frequencyHz,
            amplitudeVpp,
            dcOffsetVolt,
            outputEnabled,
          })
        : '',
    [amplitudeVpp, dcOffsetVolt, frequencyHz, outputEnabled, ownerSvg, waveform],
  );
  const updateKnob = (
    event: ReactPointerEvent<SVGSVGElement>,
    knob: 'frequency' | 'amplitude' | 'offset',
  ): void => {
    const value = signalGeneratorValueFromPointer(
      event,
      knob === 'frequency' ? 82 : knob === 'amplitude' ? 174 : 265,
      knob,
    );
    if (value === null) return;
    onChange?.(
      knob === 'frequency'
        ? { frequencyHz: value }
        : knob === 'amplitude'
          ? { amplitudeVpp: value }
          : { dcOffsetVolt: value },
    );
  };
  if (!markup)
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  return (
    <svg
      className="workbench-signal-generator-runtime"
      data-testid="signal-generator-runtime"
      data-waveform={waveform}
      data-output-enabled={String(outputEnabled)}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 579 405"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="all"
      onPointerDown={(event) =>
        instrumentPointerDown(
          event,
          '.workbench-signal-generator-',
          'power',
          onChange,
          outputEnabled,
          true,
          ['frequency', 'amplitude', 'offset'] as const,
          setDraggingKnob,
          updateKnob,
        )
      }
      {...knobDragHandlers(draggingKnob, setDraggingKnob, updateKnob, false)}
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

function OwnerOscilloscopeVisual({
  asset,
  width,
  height,
  component,
  result,
  simulationRunning,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly component: SchematicComponent;
  readonly result?: ComponentResult | undefined;
  readonly simulationRunning: boolean;
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const properties = component.stateProperties ?? {};
  const displayEnabled =
    (typeof properties['displayEnabled'] === 'boolean'
      ? properties['displayEnabled']
      : component.state !== false) && simulationRunning;
  const voltsPerDivision = Math.max(0.001, Number(properties['voltsPerDivision'] ?? 1));
  const timePerDivisionMs = Math.max(0.001, Number(properties['timePerDivisionMs'] ?? 1));
  const markup = useMemo(
    () =>
      ownerSvg
        ? oscilloscopeRuntimeMarkup(ownerSvg, {
            displayEnabled,
            voltsPerDivision,
            timePerDivisionMs,
            inputVoltageVolt: result?.oscilloscopeInputVoltageVolt ?? 0,
            ...(result?.oscilloscopeFrequencyHz === undefined
              ? {}
              : { frequencyHz: result.oscilloscopeFrequencyHz }),
            ...(result?.oscilloscopeAmplitudeVpp === undefined
              ? {}
              : { amplitudeVpp: result.oscilloscopeAmplitudeVpp }),
            ...(result?.oscilloscopeTrace === undefined ? {} : { trace: result.oscilloscopeTrace }),
          })
        : '',
    [displayEnabled, ownerSvg, result, timePerDivisionMs, voltsPerDivision],
  );
  if (!markup)
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  return (
    <svg
      className="workbench-oscilloscope-runtime"
      data-testid="oscilloscope-runtime"
      data-display-enabled={String(displayEnabled)}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 545 566"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

function OwnerPotentiometerVisual({
  asset,
  width,
  height,
  wiperPosition,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly wiperPosition: number;
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const angle = potentiometerKnobAngle(wiperPosition);
  const svg = useRef<SVGSVGElement>(null);
  // The approved artwork stays mounted. Only its two pointer strokes rotate.
  const artwork = useMemo(
    () => ({ __html: ownerSvg ? potentiometerRuntimeMarkup(ownerSvg, 0) : '' }),
    [ownerSvg],
  );
  useLayoutEffect(() => {
    const transform = potentiometerPointerTransform(wiperPosition);
    svg.current?.querySelectorAll('line[data-wiper-pointer]').forEach((line) => {
      line.setAttribute('transform', transform);
    });
  }, [artwork, wiperPosition]);
  if (!artwork.__html) {
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  }
  return (
    <svg
      ref={svg}
      data-testid="potentiometer-angle"
      data-owner-svg-state-angle={angle}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 144 164"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      dangerouslySetInnerHTML={artwork}
    />
  );
}

function OwnerDcMotorVisual({
  asset,
  width,
  height,
  motorRpm,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly motorRpm: number;
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const markup = useMemo(() => (ownerSvg ? dcMotorRuntimeMarkup(ownerSvg) : ''), [ownerSvg]);
  if (!markup) {
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  }
  const motion = dcMotorVisualMotion(motorRpm);
  const motionStyle = {
    '--workbench-dc-motor-period': `${motion.periodSeconds ?? 2.6}s`,
  } as CSSProperties;
  return (
    <svg
      data-testid="dc-motor-phase"
      data-motor-rpm={Number.isFinite(motorRpm) ? motorRpm : 0}
      data-motor-visual-direction={motion.direction}
      data-motor-visual-period-seconds={motion.periodSeconds ?? ''}
      className="workbench-dc-motor-visual"
      style={motionStyle}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 284 245"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

function OwnerGearmotorVisual({
  asset,
  width,
  height,
  motorRpm,
  outputRpm,
  simulationTimeMs,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly motorRpm: number;
  readonly outputRpm: number;
  readonly simulationTimeMs: number;
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const markup = useMemo(() => (ownerSvg ? gearmotorRuntimeMarkup(ownerSvg) : ''), [ownerSvg]);
  if (!markup) {
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  }
  const presentation = gearmotorVisualPresentation(simulationTimeMs, motorRpm, outputRpm);
  const presentationStyle = {
    '--workbench-gearmotor-motor-highlight-shift': `${presentation.motorHighlightShift.toFixed(3)}px`,
    '--workbench-gearmotor-motor-highlight-opacity': presentation.motorHighlightOpacity.toFixed(3),
    '--workbench-gearmotor-output-highlight-shift': `${presentation.outputHighlightShift.toFixed(3)}px`,
    '--workbench-gearmotor-output-highlight-opacity':
      presentation.outputHighlightOpacity.toFixed(3),
    '--workbench-gearmotor-output-shaft-scale-y': presentation.outputShaftScaleY.toFixed(3),
  } as CSSProperties;
  return (
    <svg
      data-testid="gearmotor-phase"
      data-motor-rpm={Number.isFinite(motorRpm) ? motorRpm : 0}
      data-output-rpm={Number.isFinite(outputRpm) ? outputRpm : 0}
      data-motor-visual-direction={presentation.motorDirection}
      data-output-visual-direction={presentation.outputDirection}
      className="workbench-gearmotor-visual"
      style={presentationStyle}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 514 810"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

function OwnerVibrationMotorVisual({
  asset,
  width,
  height,
  frequencyHz,
  vibrationLevelPercent,
}: {
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  readonly frequencyHz: number;
  readonly vibrationLevelPercent: number;
}): JSX.Element {
  const { source: ownerSvg, failed: ownerSvgFailed } = useOwnerSvgSource(asset);
  const markup = useMemo(() => (ownerSvg ? vibrationMotorRuntimeMarkup(ownerSvg) : ''), [ownerSvg]);
  if (!markup) {
    return (
      <OwnerSvgFallback
        asset={asset}
        width={width}
        height={height}
        failed={ownerSvgFailed}
        sourceAvailable={Boolean(ownerSvg)}
      />
    );
  }
  const motion = vibrationMotorVisualMotion(frequencyHz, vibrationLevelPercent);
  const motionStyle = {
    '--workbench-vibration-motor-period': `${motion.periodMilliseconds}ms`,
    '--workbench-vibration-motor-amplitude-x': `${motion.amplitudeX}px`,
    '--workbench-vibration-motor-amplitude-y': `${motion.amplitudeY}px`,
  } as CSSProperties;
  return (
    <svg
      data-testid="vibration-motor-motion"
      data-vibration-active={motion.active ? 'true' : 'false'}
      data-vibration-frequency-hz={Number.isFinite(frequencyHz) ? frequencyHz : 0}
      data-vibration-level-percent={
        Number.isFinite(vibrationLevelPercent) ? vibrationLevelPercent : 0
      }
      className="workbench-vibration-motor-visual"
      style={motionStyle}
      x="0"
      y="0"
      width={width}
      height={height}
      viewBox="0 0 120 370"
      preserveAspectRatio="xMidYMid meet"
      pointerEvents="none"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

// Exact segment outlines of the owner-drawn art (viewBox 0 0 12.7 19.05, units are mm).
const SEGMENT_PATHS: Readonly<Record<Exclude<SevenSegmentId, 'dp'>, string>> = {
  a: 'M 4.306 3.599 L 4.983 4.384 L 9.586 4.384 L 10.615 3.518 L 10.317 3.166 L 4.766 3.166 Z',
  b: 'M 10.832 3.788 L 9.613 4.871 L 8.963 8.551 L 9.532 9.281 L 10.182 8.767 L 11.021 4.005 Z',
  c: 'M 9.505 9.769 L 8.638 10.472 L 7.961 14.233 L 8.692 15.235 L 9.099 14.910 L 9.911 10.310 Z',
  d: 'M 2.302 15.505 L 2.600 15.857 L 7.988 15.857 L 8.449 15.451 L 7.772 14.639 L 3.304 14.639 Z',
  e: 'M 3.168 9.714 L 2.383 10.526 L 1.652 14.693 L 2.085 15.235 L 2.925 14.531 L 3.656 10.445 Z',
  f: 'M 4.035 3.788 L 3.493 4.248 L 2.735 8.551 L 3.222 9.254 L 3.981 8.605 L 4.685 4.600 Z',
  g: 'M 3.439 9.525 L 3.899 10.093 L 8.584 10.093 L 9.288 9.498 L 8.774 8.876 L 4.197 8.876 Z',
};
const SEGMENT_DP_CIRCLE = { cx: 10.467, cy: 15.304, r: 0.704 } as const;
const SEGMENT_IDS = [
  'a',
  'b',
  'c',
  'd',
  'e',
  'f',
  'g',
  'dp',
] as const satisfies readonly SevenSegmentId[];

function multimeterDisplayValue(
  simulationRunning: boolean,
  result: ComponentResult | undefined,
): string {
  if (!simulationRunning || !result?.measurementMode) return '';
  if (result.meterFuseState === 'blown') return 'FUSE';
  if (result.meterExternalPowerPresent) return 'ОШИБКА';
  if (result.meterOpenCircuit) return 'ОБРЫВ';
  if (result.meterOverload) return 'OL';
  const value = Number(result.measuredValue ?? result.voltageDrop);
  if (!Number.isFinite(value)) return '—';
  if (result.measurementMode === 'dc-current') {
    const milliamp = value * 1_000;
    const precision = Math.abs(milliamp) < 10 ? 2 : Math.abs(milliamp) < 100 ? 1 : 0;
    return `${milliamp.toFixed(precision)} mA`;
  }
  if (result.measurementMode === 'resistance') {
    const absolute = Math.abs(value);
    if (absolute >= 999_500)
      return `${(value / 1_000_000).toFixed(absolute < 10_000_000 ? 3 : 2)} MΩ`;
    if (absolute >= 999.5) return `${(value / 1_000).toFixed(absolute < 10_000 ? 3 : 2)} kΩ`;
    return `${value.toFixed(absolute < 100 ? 1 : 0)} Ω`;
  }
  const absolute = Math.abs(value);
  const precision = absolute < 10 ? 3 : absolute < 100 ? 2 : 1;
  return `${value.toFixed(precision)} V`;
}

// Keep the true emitter opacity on the measured element. Unchanged segments
// retain their SVG geometry across scans and across neighbouring digit changes.
const Segment = memo(function Segment({
  segment,
  brightness,
  simulationRunning,
  segmentColour,
}: {
  segment: SevenSegmentId;
  brightness: number;
  simulationRunning: boolean;
  segmentColour: string;
}) {
  const opacity = brightness / 100;
  // The physical duty cycle remains on the emitter. A dark lens
  // and a perceptual halo keep scanned digits legible at 25% duty.
  const halo = Math.sqrt(opacity) * 0.94;
  return segment === 'dp' ? (
    <g>
      <circle
        className="workbench-seven-segment-glow"
        stroke={segmentColour}
        cx={SEGMENT_DP_CIRCLE.cx}
        cy={SEGMENT_DP_CIRCLE.cy}
        r={SEGMENT_DP_CIRCLE.r}
        fill={segmentColour}
        opacity={opacity * 0.6}
      />
      <circle
        data-segment={segment}
        cx={SEGMENT_DP_CIRCLE.cx}
        cy={SEGMENT_DP_CIRCLE.cy}
        r={SEGMENT_DP_CIRCLE.r}
        fill={segmentColour}
        opacity={opacity}
      />
    </g>
  ) : (
    <g>
      <path
        d={SEGMENT_PATHS[segment]}
        fill={opacity > 0 ? segmentColour : '#24272b'}
        opacity={
          simulationRunning ? (opacity > 0 ? 0.83 * Math.sqrt(Math.sqrt(opacity)) : 0.83) : 0
        }
      />
      <path
        className="workbench-seven-segment-glow"
        stroke={segmentColour}
        d={SEGMENT_PATHS[segment]}
        fill={segmentColour}
        opacity={halo}
      />
      <path
        data-segment={segment}
        d={SEGMENT_PATHS[segment]}
        fill={segmentColour}
        opacity={opacity}
      />
    </g>
  );
});

export function arduinoSerialIndicator(ms: number): 'tx' | 'rx' | null {
  if ((ms >= 100 && ms < 220) || (ms >= 540 && ms < 660)) return 'tx';
  if ((ms >= 300 && ms < 420) || (ms >= 740 && ms < 860)) return 'rx';
  return null;
}

export function ProductionComponentVisual({
  entry,
  component,
  width,
  height,
  visualState,
  effectiveBrightness,
  effectiveSevenSegmentBrightness,
  effectiveArduinoLActive,
  preparedLedAsset,
  committedLedAsset,
  rollbackLedAsset,
  onLedAssetReadiness,
  result,
  selected = false,
  selectionOffset = 2,
  simulationRunning = false,
  simulationTimeMs = 0,
  serialIndicator,
  onSwitchActuate,
  onArduinoReset,
  onMultimeterModeChange,
  onRegulatedPowerSupplyChange,
  onSupplySwitchAvailability,
  onSignalGeneratorChange,
}: Props): JSX.Element {
  const properties = component.stateProperties ?? {};
  const ledColour = String(properties['ledColour'] ?? 'red');
  const segmentColourKey = String(properties['segmentColor'] ?? 'red') as SevenSegmentColour;
  const segmentColour = SEVEN_SEGMENT_COLOUR_CSS[segmentColourKey] ?? '#ff2424';
  const ledBrightness =
    entry.key === 'led-5mm' && simulationRunning
      ? Math.round(Math.min(100, Math.max(0, effectiveBrightness ?? 0)))
      : 0;
  const ledIsLit =
    entry.key === 'led-5mm' &&
    (visualState === 'lit' || visualState === 'overcurrent') &&
    ledBrightness > 0;
  const ledRuntimeState =
    entry.key !== 'led-5mm'
      ? undefined
      : !simulationRunning
        ? 'stopped'
        : visualState === 'lit'
          ? 'lit'
          : visualState === 'off'
            ? 'off'
            : 'fault';
  const rgbRed =
    entry.key === 'rgb-led' && simulationRunning
      ? Math.min(100, Math.max(0, Number(result?.branchBrightness?.['red'] ?? 0)))
      : 0;
  const rgbGreen =
    entry.key === 'rgb-led' && simulationRunning
      ? Math.min(100, Math.max(0, Number(result?.branchBrightness?.['green'] ?? 0)))
      : 0;
  const rgbBlue =
    entry.key === 'rgb-led' && simulationRunning
      ? Math.min(100, Math.max(0, Number(result?.branchBrightness?.['blue'] ?? 0)))
      : 0;
  const rgbBrightness = Math.max(rgbRed, rgbGreen, rgbBlue);
  const rgbState = rgbLedState(
    rgbRed,
    rgbGreen,
    rgbBlue,
    String(properties['commonMode'] ?? 'common-cathode') as RgbCommonMode,
  );
  const rgbColour = rgbLedColour(rgbState);
  const rgbDisplayColour = rgbLedDisplayColour(rgbState);
  const rgbDisplayOpacity = rgbLedVisualOpacity(rgbState);
  const rgbFaultState = entry.key === 'rgb-led' && visualState === 'burned' ? 'burned' : undefined;
  const rgbIsLit =
    entry.key === 'rgb-led' && simulationRunning && rgbBrightness > 0 && rgbFaultState !== 'burned';
  const rgbRuntimeState =
    entry.key !== 'rgb-led'
      ? undefined
      : !simulationRunning
        ? 'stopped'
        : (rgbFaultState ?? (rgbIsLit ? 'lit' : 'off'));
  const visualComponent: SchematicComponent =
    entry.key === 'led-5mm' && effectiveBrightness !== undefined
      ? {
          ...component,
          stateProperties: { ...properties, ledBrightness: effectiveBrightness },
        }
      : entry.key === 'incandescent-lamp' && result
        ? {
            ...component,
            stateProperties: {
              ...properties,
              lampLevel:
                (result.brightness ?? 0) >= 90
                  ? 'max'
                  : (result.brightness ?? 0) >= 45
                    ? 'on'
                    : (result.brightness ?? 0) > 0
                      ? 'dim'
                      : 'off',
            },
          }
        : component;
  const asset = visualAsset(entry, visualComponent, visualState);
  const ultrasonicImageKey = entry.familyId === 'ultrasonic-sensor' ? asset : undefined;
  const offAsset =
    entry.key === 'led-5mm'
      ? visualAsset(
          entry,
          {
            ...component,
            stateProperties: { ...properties, ledBrightness: 0, ledFault: 'none' },
          },
          'off',
        )
      : asset;
  // Prepared LED slots subscribe to recovery for their own mounted image.
  // A selected LED also mounts a separate image for its outline.
  const ownerImage = useOwnerImageHref(
    asset,
    entry.key === 'led-5mm' && !!onLedAssetReadiness && !selected,
  );
  const toleranceValue = Number(properties['tolerancePercent'] ?? 5);
  const tolerance: ResistorTolerancePercent = [1, 2, 5, 10].includes(toleranceValue)
    ? (toleranceValue as ResistorTolerancePercent)
    : 5;
  const resistorBands =
    entry.key === 'resistor-axial'
      ? resistorBandState(Math.max(0.1, Number(component.value ?? 220)), tolerance).bands
      : null;
  const selectionModelRadius = selectionOffset / TINKERCAD_MODEL_TO_WORLD;
  const selectionFilterId = `component-selection-${component.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const arduinoGlowId = `arduino-led-glow-${component.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const imageFit = entry.assetFit === 'stretch' ? 'none' : 'xMidYMid meet';
  const arduinoScale = Math.min(width / 992, height / 741);
  const arduinoOffsetX = (width - 992 * arduinoScale) / 2;
  const arduinoOffsetY = (height - 741 * arduinoScale) / 2;
  const arduinoLActive =
    entry.key === 'arduino-uno' &&
    simulationRunning &&
    (effectiveArduinoLActive ?? Number(result?.terminalVoltages['d13'] ?? 0) >= 2.5);
  const serial =
    entry.key === 'arduino-uno' && simulationRunning
      ? serialIndicator === undefined
        ? arduinoSerialIndicator(simulationTimeMs)
        : serialIndicator
      : null;
  const pirPowered =
    entry.key === 'pir-sensor' && simulationRunning && result?.sensorPowerState === 'powered';
  const pirActive =
    pirPowered &&
    Number(result?.terminalVoltages['signal']) - Number(result?.terminalVoltages['gnd']) > 2;
  const piezoFrequencyHz = entry.familyId === 'piezo' ? Number(result?.frequencyHz ?? 0) : 0;
  const piezoSoundLevel = entry.familyId === 'piezo' ? Number(result?.soundLevel ?? 0) : 0;
  const piezoActive =
    entry.familyId === 'piezo' &&
    simulationRunning &&
    result?.energized === true &&
    piezoFrequencyHz >= 20 &&
    piezoSoundLevel > 0;
  const rotatesHorizontalOwnerAsset = entry.key === 'diode-do35';
  const narrowsDo41Body = entry.key === 'diode-do41';
  const ownerAssetWidth = rotatesHorizontalOwnerAsset ? height : width;
  const ownerAssetHeight = rotatesHorizontalOwnerAsset
    ? width
    : narrowsDo41Body
      ? height * 0.88
      : height;
  const ownerAssetY = narrowsDo41Body ? height * 0.06 : 0;
  const ownerAssetTransform = rotatesHorizontalOwnerAsset
    ? `translate(${width} 0) rotate(90)`
    : undefined;
  const meterDisplay =
    entry.key === 'multimeter' ? multimeterDisplayValue(simulationRunning, result) : '';
  const meterMeasurementMode =
    entry.key === 'multimeter'
      ? String(component.stateProperties?.['measurementMode'] ?? 'dc-voltage')
      : '';
  const meterVisualMode: MultimeterVisualMode =
    meterMeasurementMode === 'dc-current'
      ? 'current'
      : meterMeasurementMode === 'resistance'
        ? 'resistance'
        : 'voltage';
  // Canonical selection contract: docs/product/electronics/README.md, section 7.
  // The rendered asset and its alpha-silhouette outline MUST share one transform;
  // per-component rectangle/capsule bounds are intentionally forbidden.
  const twoPinSwitch = entry.key === SPST_COMPONENT_TYPE;
  const usesMeasuredTinkercadGeometry =
    entry.kind === 'switch' || ['resistor-axial', 'button-tactile-6mm'].includes(entry.key);
  return (
    <svg
      className={`workbench-production-visual${
        entry.key === 'led-5mm'
          ? ` workbench-led-visual${ledIsLit ? ' is-lit' : ''}${
              visualState === 'reverse' ? ' is-reverse' : ''
            }`
          : ''
      }${entry.key === 'rgb-led' ? ` workbench-rgb-led-visual${rgbIsLit ? ' is-lit' : ''}` : ''}${
        entry.familyId === 'piezo'
          ? ` workbench-piezo-visual${piezoActive ? ' is-sounding' : ''}`
          : ''
      }`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      overflow="visible"
      data-led-colour={entry.key === 'led-5mm' ? ledColour : undefined}
      data-led-brightness={entry.key === 'led-5mm' ? ledBrightness : undefined}
      data-led-runtime-state={ledRuntimeState}
      data-rgb-red={entry.key === 'rgb-led' ? Math.round(rgbRed) : undefined}
      data-rgb-green={entry.key === 'rgb-led' ? Math.round(rgbGreen) : undefined}
      data-rgb-blue={entry.key === 'rgb-led' ? Math.round(rgbBlue) : undefined}
      data-rgb-colour={entry.key === 'rgb-led' ? rgbColour : undefined}
      data-rgb-runtime-state={rgbRuntimeState}
      data-piezo-frequency={entry.familyId === 'piezo' ? piezoFrequencyHz : undefined}
      data-piezo-sounding={entry.familyId === 'piezo' ? String(piezoActive) : undefined}
      style={
        {
          ...(rgbIsLit ? { '--workbench-rgb-led-glow': rgbDisplayColour } : {}),
          '--workbench-readout-mirror-x': properties['mirrorX'] === true ? -1 : 1,
          '--workbench-readout-mirror-y': properties['mirrorY'] === true ? -1 : 1,
        } as CSSProperties
      }
      role="presentation"
    >
      {selected && !usesMeasuredTinkercadGeometry ? (
        <g
          className="workbench-selection-silhouette"
          pointerEvents="none"
          aria-hidden="true"
          transform={ownerAssetTransform}
        >
          <defs>
            <filter
              id={selectionFilterId}
              x={-selectionOffset * 2}
              y={ownerAssetY - selectionOffset * 2}
              width={ownerAssetWidth + selectionOffset * 4}
              height={ownerAssetHeight + selectionOffset * 4}
              filterUnits="userSpaceOnUse"
              primitiveUnits="userSpaceOnUse"
              colorInterpolationFilters="sRGB"
            >
              <feMorphology
                in="SourceAlpha"
                operator="dilate"
                radius={selectionOffset}
                result="expanded"
              />
              <feComposite in="expanded" in2="SourceAlpha" operator="out" result="outline" />
              <feFlood floodColor="#3b8ed7" result="outlineColour" />
              <feComposite in="outlineColour" in2="outline" operator="in" />
            </filter>
          </defs>
          {entry.key === 'piezo-disc' ? (
            <g className="workbench-piezo-selection-copy" filter={`url(#${selectionFilterId})`}>
              <OwnerPiezoVisual
                asset={asset}
                width={ownerAssetWidth}
                height={ownerAssetHeight}
                viewBox={entry.viewBox}
              />
            </g>
          ) : (
            <image
              key={ultrasonicImageKey}
              ref={ownerImage.mountHref}
              onError={ownerImage.onError}
              onLoad={ownerImage.onLoad}
              y={ownerAssetY}
              width={ownerAssetWidth}
              height={ownerAssetHeight}
              preserveAspectRatio={narrowsDo41Body ? 'none' : imageFit}
              filter={`url(#${selectionFilterId})`}
            />
          )}
        </g>
      ) : null}
      {entry.key === 'resistor-axial' ? (
        <g
          className="workbench-owner-resistor"
          data-visual-contract="tinkercad-four-pitch"
          transform={`translate(${width / 2} ${height / 2}) scale(${TINKERCAD_MODEL_TO_WORLD})`}
        >
          {selected ? (
            <g className="workbench-tinkercad-selection" pointerEvents="none">
              <line
                x1="0"
                y1="-20"
                x2="0"
                y2="20"
                fill="none"
                stroke="#3b8ed7"
                strokeWidth={2 + 2 * selectionModelRadius}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d={TINKERCAD_RESISTOR_BODY}
                fill="#3b8ed7"
                stroke="#3b8ed7"
                strokeWidth={2 * selectionModelRadius}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          ) : null}
          <line
            x1="0"
            y1="-20"
            x2="0"
            y2="20"
            stroke="#8c8c8c"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path d={TINKERCAD_RESISTOR_BODY} fill="#d9b477" />
          {resistorBands ? (
            <g data-testid="resistor-colour-bands">
              {TINKERCAD_RESISTOR_BAND_PATHS.map((path, index) => {
                const sourceIndex = [0, 1, 2, 3][index] as number;
                const band = resistorBands[sourceIndex];
                return band ? (
                  <path
                    key={`${band}-${index}`}
                    data-band={index + 1}
                    d={path}
                    fill={RESISTOR_BAND_CSS[band]}
                  />
                ) : null;
              })}
              <rect x="-0.16" y="-9.57" width="4.63" height="0.97" opacity="0.4" />
              <rect x="-4.65" y="-9.57" width="2.38" height="0.97" fill="#ffff33" opacity="0.5" />
            </g>
          ) : null}
        </g>
      ) : entry.key === 'button-tactile-6mm' ? (
        <g
          className="workbench-tinkercad-button"
          data-visual-contract="tinkercad-four-pin-6x6"
          transform={`translate(${width / 2} ${height / 2}) scale(${TINKERCAD_MODEL_TO_WORLD})`}
        >
          {selected ? (
            <g className="workbench-tinkercad-selection" pointerEvents="none">
              <line
                x1="-10"
                y1="-15"
                x2="-10"
                y2="15"
                stroke="#3b8ed7"
                strokeWidth={2 + 2 * selectionModelRadius}
                strokeLinecap="round"
              />
              <line
                x1="10"
                y1="-15"
                x2="10"
                y2="15"
                stroke="#3b8ed7"
                strokeWidth={2 + 2 * selectionModelRadius}
                strokeLinecap="round"
              />
              <rect
                x="-12"
                y="-12"
                width="24"
                height="24"
                rx="1"
                fill="none"
                stroke="#3b8ed7"
                strokeWidth={2 * selectionModelRadius}
              />
            </g>
          ) : null}
          <line
            x1="-10"
            y1="-15"
            x2="-10"
            y2="15"
            stroke="#8c8c8c"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <line
            x1="10"
            y1="-15"
            x2="10"
            y2="15"
            stroke="#8c8c8c"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <rect x="-12" y="-12" width="24" height="24" rx="1" fill="#bfbfbf" />
          <path d={TINKERCAD_BUTTON_FRAME} fill="#a3a3a3" />
          {[
            [-8.58, -8.58],
            [8.58, -8.58],
            [-8.58, 8.57],
            [8.58, 8.57],
          ].map(([cx, cy]) => (
            <circle key={`${cx}:${cy}`} cx={cx} cy={cy} r="2.5" fill="#4c4c4c" />
          ))}
          {visualState !== 'pressed' ? <circle cx="0" cy="1.5" r="6.99" opacity="0.3" /> : null}
          <circle cx="0" cy="0" r="6.99" fill="#333333" />
          <path d={TINKERCAD_BUTTON_RIM} fill="#f4f4f4" opacity="0.2" />
        </g>
      ) : entry.kind === 'switch' ? (
        <g
          className="workbench-tinkercad-switch"
          data-visual-contract={`tinkercad-sp${twoPinSwitch ? 'st-two' : 'dt-three'}-pin`}
          transform={`translate(${width / 2} ${height}) scale(${TINKERCAD_MODEL_TO_WORLD})`}
        >
          {selected ? (
            <g className="workbench-tinkercad-selection" pointerEvents="none">
              {(twoPinSwitch ? [-10, 0] : [-10, 0, 10]).map((x) => (
                <line
                  key={x}
                  x1={x}
                  x2={x}
                  y2="-5"
                  stroke="#3b8ed7"
                  strokeWidth={2 + 2 * selectionModelRadius}
                  strokeLinecap="round"
                />
              ))}
              <rect
                x="-14"
                y="-15"
                width="28"
                height="10"
                rx="1"
                fill="#3b8ed7"
                stroke="#3b8ed7"
                strokeWidth={2 * selectionModelRadius}
              />
            </g>
          ) : null}
          {(twoPinSwitch ? [-10, 0] : [-10, 0, 10]).map((x) => (
            <line
              key={x}
              x1={x}
              x2={x}
              y2="-5"
              stroke="#8c8c8c"
              strokeWidth="2"
              strokeLinecap="round"
            />
          ))}
          <g
            data-testid="spdt-actuator"
            transform="translate(0 -10)"
            onPointerDown={
              onSwitchActuate
                ? (event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    onSwitchActuate();
                  }
                : undefined
            }
          >
            <rect x="-14" y="-5" width="28" height="10" rx="1" fill="#565656" />
            <rect x="-9.5" y="-3.75" width="19" height="7.5" fill="#222222" />
            <g transform={visualState === 'on' ? undefined : 'translate(-10 0)'} stroke="#afafaf">
              {[2, 3.5, 5, 6.5, 8].map((x) => (
                <line key={x} x1={x} y1="-2.75" x2={x} y2="2.75" />
              ))}
            </g>
          </g>
        </g>
      ) : (
        <>
          {entry.familyId === 'piezo' ? (
            <OwnerPiezoVisual asset={asset} width={width} height={height} viewBox={entry.viewBox} />
          ) : isLineSensorType(entry.familyId) ? (
            <svg width={width} height={height} viewBox="0 0 12 43" pointerEvents="none">
              <image href={asset} width={12} height={43} />
              {entry.familyId === LINE_SENSOR_DIGITAL ? (
                <>
                  <path
                    d="M2.68 17.05H6.02"
                    stroke="#272942"
                    strokeWidth=".69"
                    transform={`rotate(${(lineThresholdPercent(component) - 50) * 2.7} 4.35 17.05)`}
                  />
                  {simulationRunning &&
                  lineSensorReading(result?.terminalVoltages).logic === 'HIGH' ? (
                    <rect x="8.53" y="16.2" width="2.1" height="1.68" rx=".18" fill="#abff51" />
                  ) : null}
                </>
              ) : null}
              <g
                data-testid="line-sensor-surface"
                data-output={entry.familyId === LINE_SENSOR_DIGITAL ? 'DO' : 'AO'}
                data-reflectance={lineReflectance(component.wiperPosition)}
              >
                <rect
                  x={0.25}
                  y={38.25}
                  width={11.5}
                  height={4.5}
                  rx={0.85}
                  fill={`hsl(213 15% ${10 + lineReflectance(component.wiperPosition) * 0.88}%)`}
                  stroke="#8a9eae"
                  strokeWidth={0.32}
                />
                <text
                  x={6}
                  y={41.25}
                  textAnchor="middle"
                  fontSize={2.2}
                  fontWeight={700}
                  fill={lineReflectance(component.wiperPosition) >= 50 ? '#102032' : '#f8fafc'}
                >
                  {lineReflectance(component.wiperPosition)}%
                </text>
              </g>
            </svg>
          ) : entry.key === 'potentiometer' ? (
            <OwnerPotentiometerVisual
              asset={asset}
              width={width}
              height={height}
              wiperPosition={component.wiperPosition ?? 0.5}
            />
          ) : entry.key === 'dc-motor' ? (
            <OwnerDcMotorVisual
              asset={asset}
              width={width}
              height={height}
              motorRpm={simulationRunning ? Number(result?.motorRpm ?? 0) : 0}
            />
          ) : entry.key === 'gearmotor' ? (
            <OwnerGearmotorVisual
              asset={asset}
              width={width}
              height={height}
              motorRpm={simulationRunning ? Number(result?.motorRpm ?? 0) : 0}
              outputRpm={simulationRunning ? Number(result?.outputRpm ?? 0) : 0}
              simulationTimeMs={simulationRunning ? simulationTimeMs : 0}
            />
          ) : entry.key === 'vibration-motor' ? (
            <OwnerVibrationMotorVisual
              asset={asset}
              width={width}
              height={height}
              frequencyHz={simulationRunning ? Number(result?.vibrationFrequencyHz ?? 0) : 0}
              vibrationLevelPercent={
                simulationRunning ? Number(result?.vibrationLevelPercent ?? 0) : 0
              }
            />
          ) : entry.key === 'servo-motor' ? (
            <OwnerServoVisual
              asset={asset}
              width={width}
              height={height}
              angleDegrees={
                simulationRunning
                  ? Number(result?.servoShaftAngleDegrees ?? result?.servoAngleDegrees ?? 90)
                  : 90
              }
            />
          ) : entry.key === 'multimeter' ? (
            <OwnerMultimeterVisual
              asset={asset}
              width={width}
              height={height}
              measurementMode={meterVisualMode}
              displayValue={meterDisplay}
              measuredValue={
                simulationRunning && result?.measuredValue !== undefined
                  ? result.measuredValue
                  : undefined
              }
              onModeChange={onMultimeterModeChange}
            />
          ) : entry.key === 'regulated-power-supply' ? (
            <OwnerRegulatedPowerSupplyVisual
              asset={asset}
              width={width}
              height={height}
              component={component}
              result={result}
              simulationRunning={simulationRunning}
              onChange={onRegulatedPowerSupplyChange}
              onSwitchAvailability={onSupplySwitchAvailability}
            />
          ) : entry.key === 'signal-generator' ? (
            <OwnerSignalGeneratorVisual
              asset={asset}
              width={width}
              height={height}
              component={component}
              onChange={onSignalGeneratorChange}
            />
          ) : entry.key === 'oscilloscope' ? (
            <OwnerOscilloscopeVisual
              asset={asset}
              width={width}
              height={height}
              component={component}
              result={result}
              simulationRunning={simulationRunning}
            />
          ) : entry.key === 'led-5mm' && onLedAssetReadiness ? (
            <OwnerPreparedLedImage
              key={`${component.id}:${offAsset}`}
              asset={simulationRunning ? asset : visualAsset(entry, component, 'off')}
              offAsset={offAsset}
              componentId={component.id}
              running={simulationRunning}
              prepared={preparedLedAsset}
              committed={committedLedAsset}
              rollback={rollbackLedAsset}
              onReadiness={onLedAssetReadiness}
              y={ownerAssetY}
              width={ownerAssetWidth}
              height={ownerAssetHeight}
              transform={ownerAssetTransform}
              preserveAspectRatio={imageFit}
            />
          ) : (
            <>
              <image
                key={ultrasonicImageKey}
                className={entry.key === 'led-5mm' ? 'workbench-led-asset' : undefined}
                ref={ownerImage.mountHref}
                onError={ownerImage.onError}
                onLoad={ownerImage.onLoad}
                data-owner-image-status={ownerImage.failed ? 'failed' : undefined}
                y={ownerAssetY}
                width={ownerAssetWidth}
                height={ownerAssetHeight}
                transform={ownerAssetTransform}
                preserveAspectRatio={narrowsDo41Body ? 'none' : imageFit}
                pointerEvents="none"
              />
              {ownerImage.failed && (
                <OwnerAssetErrorBadge width={width} height={height} testId="owner-image-error" />
              )}
            </>
          )}
          {entry.key === 'temperature-sensor' ? (
            <g className="workbench-temperature-sensor-mark" pointerEvents="none">
              <rect
                x={width * 0.1}
                y={height * 0.2}
                width={width * 0.8}
                height={height * 0.55}
                rx={width * 0.12}
              />
              <text x={width * 0.5} y={height * 0.49} fontSize={width * 0.25}>
                TMP
              </text>
            </g>
          ) : null}
        </>
      )}

      {entry.key === 'l298n-motor-driver' ? (
        <L298nLedOverlay
          componentId={component.id}
          powered={simulationRunning && result?.lit === true}
        />
      ) : null}

      {entry.key === 'pir-sensor' && pirPowered ? (
        <g
          pointerEvents="none"
          data-testid="pir-lens"
          data-detected={String(pirActive)}
          transform={`translate(${width * 0.493} ${height * 0.405})`}
        >
          <circle
            r={width * 0.221}
            fill={pirActive ? '#20ce9b' : 'none'}
            fillOpacity={0.19}
            stroke={pirActive ? '#00946e' : '#467994'}
            strokeWidth={2.2}
          />
          {pirActive ? (
            <g
              className="workbench-pir-motion"
              fill="none"
              stroke="#006a56"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="4" cy="-19" r="4" fill="currentColor" />
              <path d="M-19 -1 L-8 -10 L2 -9 L12 1 H21 M2 -9 L-4 5 L-17 20 M-4 5 L8 11 L9 23" />
            </g>
          ) : null}
        </g>
      ) : null}
      {entry.familyId === 'piezo' && piezoActive ? (
        <g
          className="workbench-piezo-waves"
          data-testid="piezo-sound-waves"
          opacity={piezoActive ? 1 : 0}
          transform={`translate(${width * 0.75} ${height * 0.23})`}
          pointerEvents="none"
        >
          <path
            d={`M${width * 0.12} ${-height * 0.08} Q${width * 0.31} ${height * 0.08} ${width * 0.12} ${height * 0.24}`}
          />
          <path d={`M0 0 Q${width * 0.09} ${height * 0.08} 0 ${height * 0.16}`} />
          <path
            d={`M${width * 0.06} ${-height * 0.04} Q${width * 0.19} ${height * 0.08} ${width * 0.06} ${height * 0.2}`}
          />
        </g>
      ) : null}

      {entry.key === 'rgb-led' ? (
        <ellipse
          data-testid="rgb-led-mixture"
          className="workbench-rgb-led-mixture"
          cx={width * 0.5}
          cy={height * 0.36}
          rx={width * 0.24}
          ry={height * 0.27}
          fill={rgbDisplayColour}
          opacity={rgbIsLit ? rgbDisplayOpacity : 0}
        />
      ) : null}

      {entry.key === 'arduino-uno' ? (
        <g
          data-testid="arduino-runtime-indicators"
          transform={`translate(${arduinoOffsetX} ${arduinoOffsetY}) scale(${arduinoScale})`}
        >
          <defs>
            {['#a8ff7a', '#fff16a'].map((color, i) => (
              <radialGradient key={color} id={arduinoGlowId + i}>
                <stop stopColor={color} stopOpacity=".68" />
                <stop offset="1" stopColor={color} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>
          {[
            { id: 'l', x: 443, y: 178, width: 16, height: 15, active: arduinoLActive },
            { id: 'tx', x: 443, y: 239, width: 15, height: 15, active: serial === 'tx' },
            { id: 'rx', x: 443, y: 270, width: 15, height: 15, active: serial === 'rx' },
            {
              id: 'on',
              x: 843,
              y: 238,
              width: 17,
              height: 15,
              active: simulationRunning,
            },
          ].map((indicator) => (
            <g key={indicator.id} pointerEvents="none">
              <ellipse
                cx={indicator.x + indicator.width / 2}
                cy={indicator.y + indicator.height / 2}
                rx={indicator.width * 1.5}
                ry={indicator.height * 1.5}
                fill={'url(#' + arduinoGlowId + (indicator.id === 'on' ? 0 : 1) + ')'}
                opacity={indicator.active ? 1 : 0}
              />
              <rect
                data-testid={`arduino-led-${indicator.id}`}
                data-active={indicator.active ? 'true' : 'false'}
                x={indicator.x}
                y={indicator.y}
                width={indicator.width}
                height={indicator.height}
                rx="2"
                fill={indicator.id === 'on' ? '#a8ff7a' : '#fff16a'}
                opacity={indicator.active ? 1 : 0}
              />
            </g>
          ))}
          {onArduinoReset ? (
            <rect
              data-testid="arduino-reset-button"
              x="120"
              y="32"
              width="120"
              height="116"
              rx="14"
              fill="#ffffff"
              fillOpacity="0.001"
              pointerEvents="all"
              role="button"
              tabIndex={0}
              aria-label="Перезапустить Arduino"
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onArduinoReset();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  event.stopPropagation();
                  onArduinoReset();
                }
              }}
              style={{ cursor: 'pointer' }}
            />
          ) : null}
        </g>
      ) : null}

      {entry.key === 'potentiometer' && !isLineSensorType(entry.familyId) ? (
        <g
          data-testid="potentiometer-legacy-vector-contract"
          data-owner-svg-state-angle={potentiometerKnobAngle(component.wiperPosition ?? 0.5)}
          display="none"
          aria-hidden="true"
        >
          <path d={TINKERCAD_POTENTIOMETER_KNOB} />
          <path d={TINKERCAD_POTENTIOMETER_POINTER} />
        </g>
      ) : null}

      {entry.key === 'seven-segment-display' ? (
        <g data-testid="seven-segment-state" pointerEvents="none">
          <g transform={`scale(${width / 12.7} ${height / 19.05})`}>
            {SEGMENT_IDS.map((segment) => {
              const brightness = simulationRunning
                ? Math.min(
                    100,
                    Math.max(
                      0,
                      Number(
                        effectiveSevenSegmentBrightness?.[segment] ??
                          result?.branchBrightness?.[segment] ??
                          0,
                      ),
                    ),
                  )
                : 0;
              return (
                <Segment
                  key={segment}
                  segment={segment}
                  brightness={brightness}
                  simulationRunning={simulationRunning}
                  segmentColour={segmentColour}
                />
              );
            })}
          </g>
        </g>
      ) : null}
    </svg>
  );
}
