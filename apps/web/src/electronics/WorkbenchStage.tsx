import { SPST_COMPONENT_TYPE } from './component-catalog';
import { computeSupplySwitchClipGeometry } from './supply-switch-hit-geometry';
import {
  memo,
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { SchematicComponent } from '../api';
import { photoresistorIlluminanceLux, photoresistorResistanceOhm } from '@asa-lab/electronics';
import {
  catalogEntry,
  componentPointPosition,
  l298nExternalEnablePad,
  renderedSize,
  terminalPosition,
} from './component-catalog';
import { ProductionComponentVisual } from './NativeOpticalComponentVisual';
import { NativeLedDiagnostic } from './NativeLedDiagnostic';
import { UltrasonicTargetOverlay } from './UltrasonicDistanceControls';
import { CanvasAnnotationEditor, CanvasAnnotationLayer } from './CanvasAnnotationLayer';
import {
  useCommittedWorkbenchPresentation,
  type WorkbenchDiagnosticIndicatorsController,
  type WorkbenchComponentBodyController,
} from './committed-result-presentation';
import {
  paintedComponentBounds,
  paintedComponentPoint,
  topRightBadgeAnchor,
} from './component-presentation-geometry';
import { productionBreadboard } from './production-manifest-adapter';
import {
  diagnosticBadgeGeometry,
  roundedWirePath,
  stageReadoutGeometry,
  TERMINAL_HIT_RADIUS,
  TERMINAL_HIT_CORNER_RADIUS,
  TERMINAL_MARKER_SIZE,
  WIRE_ENDPOINT_HIT_RADIUS,
  WIRE_ENDPOINT_VISIBLE_RADIUS,
  wireGuideAxes,
  wirePoints,
} from './workbench-geometry';
import {
  createQuietAssetRecovery,
  formatMotorRpm,
  gearmotorDiagnosticBodyBounds,
  gearmotorRpmBodyPoint,
} from './production-asset-contracts';
import { CircuitIcon, FitIcon, ZoomInIcon, ZoomOutIcon } from './workbench-icons';
import { componentTransform } from './workbench-model';
import {
  breadboardsFirst,
  DEFAULT_WIRE_COLOR,
  terminalPositionInDocument,
  wiresAboveComponentBody,
} from './circuit-presentation';
import {
  componentAssetContainsPoint,
  componentAssetVisibleBounds,
  componentHitMaskStatus,
  preloadComponentHitMask,
} from './component-hit-testing';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';
import { formatIlluminanceLux, photoresistorLightCondition } from './photoresistor-presentation';

type BreadboardHover = { boardId: string; groupId: string; holeId: string } | null;

const BreadboardTerminalOverlay = memo(function BreadboardTerminalOverlay({
  component,
  label,
  selected,
  hidden,
  pendingHoleId,
  dropHoleId,
  controllerRef,
}: {
  component: SchematicComponent;
  label: string;
  selected: boolean;
  hidden: boolean;
  pendingHoleId: string | null;
  dropHoleId: string | null;
  controllerRef: MutableRefObject<ElectronicsWorkbenchController>;
}): JSX.Element {
  // Hover is local to a single board and must not re-render the entire stage.
  const [hover, setHoveredBreadboardNet] = useState<BreadboardHover>(null);
  const hoveredHoleId = hover?.holeId;
  const hoveredGroupId = hover?.groupId;
  // Idle holes need only their accessible hit targets. The decorative marker
  // and net ring exist only while their hole or group is active, so the large
  // board does not carry thousands of invisible SVG nodes through idle work.
  const targets = useMemo(() => {
    if (hidden) return [];
    return (productionBreadboard(component.componentTypeId ?? '')?.holes ?? []).map((hole) => {
      const point = componentPointPosition(
        component,
        component.position,
        hole,
        component.rotation ?? 0,
      );
      if (!point) return null;
      const terminalHitRadius = TERMINAL_HIT_RADIUS;
      const hitTarget = (
        <rect
          className="workbench-breadboard-hole-hit"
          x={point.x - terminalHitRadius}
          y={point.y - terminalHitRadius}
          width={terminalHitRadius * 2}
          height={terminalHitRadius * 2}
          rx={TERMINAL_HIT_CORNER_RADIUS}
          data-terminal-component-id={component.id}
          data-terminal-id={hole.id}
          role="button"
          tabIndex={0}
          aria-label={`${label}: отверстие ${hole.id}`}
          onFocus={() =>
            setHoveredBreadboardNet({
              boardId: component.id,
              groupId: hole.groupId,
              holeId: hole.id,
            })
          }
          onBlur={() => setHoveredBreadboardNet(null)}
          onPointerDown={(event) =>
            controllerRef.current.startWireTerminalPointer(event, component.id, hole.id)
          }
          onClick={(event) => {
            event.stopPropagation();
            const controller = controllerRef.current;
            if (!controller.consumeTerminalClick(event.detail)) {
              controller.clickTerminal(component.id, hole.id, event.shiftKey, {
                x: event.clientX,
                y: event.clientY,
              });
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              controllerRef.current.clickTerminal(component.id, hole.id);
            }
          }}
        />
      );
      // Reuse idle element identities. Only the highlighted electrical group
      // and the two wire endpoints need new elements for a pointer transition.
      const render = (
        pending: boolean,
        dropTarget: boolean,
        connected: boolean,
        active: boolean,
      ) => {
        return (
          <g
            key={hole.id}
            className={`workbench-breadboard-terminal${pending ? ' pending' : ''}${
              dropTarget ? ' drop-target' : ''
            }${connected ? ' connected' : ''}`}
            data-hole-id={hole.id}
            data-group-id={hole.groupId}
            onPointerEnter={() =>
              setHoveredBreadboardNet({
                boardId: component.id,
                groupId: hole.groupId,
                holeId: hole.id,
              })
            }
            onPointerLeave={() => setHoveredBreadboardNet(null)}
          >
            {hitTarget}
            {active ? (
              <>
                <rect
                  className="workbench-contact-square"
                  x={point.x - TERMINAL_MARKER_SIZE / 2}
                  y={point.y - TERMINAL_MARKER_SIZE / 2}
                  width={TERMINAL_MARKER_SIZE}
                  height={TERMINAL_MARKER_SIZE}
                  rx={1}
                />
                <circle className="workbench-breadboard-hole" cx={point.x} cy={point.y} r="2.3" />
              </>
            ) : null}
            {connected ? (
              <circle className="workbench-breadboard-net-ring" cx={point.x} cy={point.y} r="4.5" />
            ) : null}
          </g>
        );
      };
      return { hole, render, idle: render(false, false, false, false) };
    });
  }, [hidden, component, label, controllerRef, setHoveredBreadboardNet]);
  const holes = useMemo(
    () =>
      targets.map((target) => {
        if (!target) return null;
        const { hole } = target;
        const dropTarget = dropHoleId === hole.id;
        const pending = pendingHoleId === hole.id || dropTarget;
        const connected = hoveredGroupId === hole.groupId;
        const active = pending || hoveredHoleId === hole.id;

        return connected || active
          ? target.render(pending, dropTarget, connected, active)
          : target.idle;
      }),
    [targets, pendingHoleId, dropHoleId, hoveredGroupId, hoveredHoleId],
  );
  return (
    <g
      className={selected ? 'workbench-component-selected' : undefined}
      data-testid="component-terminal-overlay"
      data-component-id={component.id}
      data-kind={component.kind}
    >
      {holes}
    </g>
  );
});

/** A single owner-art preview across the shelf, canvas and viewport edges. */
function PickedUpPart({
  controller: c,
}: {
  controller: ElectronicsWorkbenchController;
}): JSX.Element | null {
  const placing = c.catalogPlacement;
  useLayoutEffect(() => c.syncCatalogPreview());
  if (!placing) return null;
  const entry = catalogEntry(placing.componentTypeId);
  if (!entry) return null;
  const size = renderedSize(entry, 0);
  const bounds = renderedSize(entry, entry.defaultRotation);
  const component: SchematicComponent = {
    id: 'catalog-pointer-preview',
    kind: entry.kind,
    componentTypeId: entry.key,
    variantId: entry.variantId,
    position: { x: 0, y: 0 },
    value: entry.defaultValue,
    ...(entry.defaultState === undefined ? {} : { state: entry.defaultState }),
    rotation: entry.defaultRotation,
    stateProperties: { ...entry.defaultStateProperties },
  };
  return (
    <div
      className="workbench-picked-up"
      data-testid="catalog-placement-preview"
      ref={c.catalogPreviewRef}
      aria-hidden="true"
      style={{ visibility: 'hidden' }}
    >
      <svg viewBox={`0 0 ${bounds.width} ${bounds.height}`} width="100%" height="100%">
        <g transform={componentTransform(component)}>
          <ProductionComponentVisual
            entry={entry}
            component={component}
            width={size.width}
            height={size.height}
            visualState={entry.key === SPST_COMPONENT_TYPE && entry.defaultState ? 'on' : 'default'}
            effectiveBrightness={0}
          />
        </g>
      </svg>
    </div>
  );
}

function tooltipWidth(label: string, zoom: number): number {
  return Math.max(58, label.length * 7.4 + 18) / zoom;
}

function tooltipPlacement(
  label: string,
  point: { readonly x: number; readonly y: number },
  viewBox: { readonly x: number; readonly y: number; readonly width: number },
  zoom: number,
): { readonly x: number; readonly y: number; readonly width: number; readonly textY: number } {
  const width = tooltipWidth(label, zoom);
  const margin = 8 / zoom;
  const half = width / 2;
  const centre = Math.min(
    viewBox.x + viewBox.width - half - margin,
    Math.max(viewBox.x + half + margin, point.x),
  );
  const above = -36 / zoom;
  const below = 14 / zoom;
  const y = point.y + above < viewBox.y + margin ? below : above;
  return { x: centre - point.x - half, y, width, textY: y + 15 / zoom };
}

function componentBodyContainsClientPoint(
  part: SVGGElement,
  clientX: number,
  clientY: number,
  entry: NonNullable<ReturnType<typeof catalogEntry>>,
  size: { readonly width: number; readonly height: number },
): boolean {
  // SPST is a derived runtime shape, never the three-pin reference alpha mask.
  if (entry.key === SPST_COMPONENT_TYPE)
    return Boolean(
      part
        .querySelector('.workbench-tinkercad-switch')
        ?.contains(window.document.elementFromPoint(clientX, clientY)),
    );
  const matrix = part.getScreenCTM();
  const canvas = part.ownerSVGElement;
  if (!matrix || !canvas) return false;
  const point = canvas.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const local = point.matrixTransform(matrix.inverse());
  return componentAssetContainsPoint(entry, size.width, size.height, local);
}

function isVisibleComponentBody(
  event: {
    readonly currentTarget: SVGGElement;
    readonly clientX: number;
    readonly clientY: number;
  },
  entry: NonNullable<ReturnType<typeof catalogEntry>>,
  size: { readonly width: number; readonly height: number },
): boolean {
  return componentBodyContainsClientPoint(
    event.currentTarget,
    event.clientX,
    event.clientY,
    entry,
    size,
  );
}

function MotorReadouts({
  controller,
  components: orderedComponents,
}: {
  controller: ElectronicsWorkbenchController;
  components: readonly SchematicComponent[];
}): JSX.Element {
  const c = useCommittedWorkbenchPresentation(controller);
  const readoutGeometry = stageReadoutGeometry(c.viewport.zoom);
  return (
    <>
      {orderedComponents.flatMap((component) => {
        const isDirectMotor = component.componentTypeId === 'dc-motor';
        const isGearmotor = component.componentTypeId === 'gearmotor';
        if (!isDirectMotor && !isGearmotor) return [];
        const entry = catalogEntry(component);
        if (!entry?.asset || !entry.terminals || !entry.simulationSupported) return [];
        const baseSize = renderedSize(entry, 0);
        const bounds = renderedSize(entry, component.rotation ?? 0);
        const paintedBounds = paintedComponentBounds(
          component,
          baseSize,
          bounds,
          componentAssetVisibleBounds(entry, baseSize.width, baseSize.height),
        );
        const result = c.runtimePresentationResultByComponent.get(component.id);
        const rpm = c.simulationRunning
          ? Number(isGearmotor ? (result?.outputRpm ?? 0) : (result?.motorRpm ?? 0))
          : 0;
        const label = formatMotorRpm(rpm);
        const gearmotorReadoutPoint = isGearmotor
          ? paintedComponentPoint(
              component,
              baseSize,
              bounds,
              gearmotorRpmBodyPoint(baseSize.width, baseSize.height),
            )
          : null;
        return [
          <text
            key={`motor-rpm:${component.id}`}
            className={`workbench-stage-readout workbench-motor-rpm${
              isGearmotor ? ' workbench-gearmotor-rpm' : ''
            }`}
            data-testid={isGearmotor ? 'gearmotor-output-rpm' : 'dc-motor-rpm'}
            data-screen-upright="true"
            data-placement={isGearmotor ? 'primary-body' : 'above-component'}
            data-component-id={component.id}
            x={gearmotorReadoutPoint?.x ?? (paintedBounds.minX + paintedBounds.maxX) / 2}
            y={gearmotorReadoutPoint?.y ?? paintedBounds.minY - readoutGeometry.gap}
            fontSize={readoutGeometry.fontSize * (isGearmotor ? 1.4 : 1)}
            textAnchor="middle"
            dominantBaseline={isGearmotor ? 'middle' : 'auto'}
            pointerEvents="none"
            aria-label={`${isGearmotor ? 'Скорость выходного вала' : 'Скорость двигателя'}: ${label}`}
          >
            {label}
          </text>,
        ];
      })}
    </>
  );
}

export function WorkbenchDiagnosticIndicators({
  controller,
  components: orderedComponents,
}: {
  controller: WorkbenchDiagnosticIndicatorsController;
  components: readonly SchematicComponent[];
}): JSX.Element {
  const c = useCommittedWorkbenchPresentation(controller, (projection) =>
    JSON.stringify([
      [...projection.diagnosticsByComponent],
      orderedComponents
        .filter((component) => component.kind === 'rgb-led')
        .map(
          (component) =>
            projection.runtimePresentationResultByComponent.get(component.id)?.presentationState,
        ),
    ]),
  );
  const badgeGeometry = diagnosticBadgeGeometry(c.viewport.zoom);
  return (
    <>
      {orderedComponents
        .filter((component) => component.kind !== 'wire')
        .map((component) => {
          const entry = catalogEntry(component);
          if (!entry?.asset || !entry.terminals || !entry.simulationSupported) return null;
          const baseSize = renderedSize(entry, 0);
          const bounds = renderedSize(entry, component.rotation ?? 0);
          const alphaBounds = componentAssetVisibleBounds(entry, baseSize.width, baseSize.height);
          const anchorBounds =
            entry.key === 'gearmotor'
              ? gearmotorDiagnosticBodyBounds(baseSize.width, baseSize.height)
              : alphaBounds;
          const paintedBounds = paintedComponentBounds(component, baseSize, bounds, anchorBounds);
          const badgeAnchor = topRightBadgeAnchor(paintedBounds, badgeGeometry.radius);
          const badgeAnchorKind =
            entry.key === 'gearmotor' ? 'primary-body-top-right' : 'owner-alpha-top-right';
          return (
            <NativeLedDiagnostic
              key={component.id}
              controller={c}
              component={component}
              entryKey={entry.key}
              baseSize={baseSize}
              badgeAnchor={badgeAnchor}
              badgeAnchorKind={badgeAnchorKind}
              badgeGeometry={badgeGeometry}
            />
          );
        })}
    </>
  );
}

export function WorkbenchComponentBody({
  controller,
  component,
  onSupplySwitchAvailability,
}: {
  controller: WorkbenchComponentBodyController;
  component: SchematicComponent;
  onSupplySwitchAvailability?: ((id: string, available: boolean) => void) | undefined;
}): JSX.Element | null {
  const c = useCommittedWorkbenchPresentation(controller, (projection) => {
    const result = projection.runtimePresentationResultByComponent.get(component.id);
    return JSON.stringify([
      result?.presentationState,
      result?.sourceOperatingMode,
      result?.illuminanceLux,
      component.kind === 'photoresistor' ? result?.effectiveResistanceOhm : undefined,
      projection.errorDiagnosticComponentIds.has(component.id),
      (projection.diagnosticsByComponent.get(component.id) ?? []).map((item) => item.code),
    ]);
  });
  // This is the parent-render fallback. Live native/ordinary visual leaves own
  // their observation; do not re-read the parent's stale callback on every commit.
  const visualState = useMemo(
    () => controller.componentVisualState(component),
    [controller, component],
  );
  const document = c.document!;
  const entry = catalogEntry(component);
  if (!entry?.asset || !entry.terminals) return null;
  const baseSize = renderedSize(entry, 0);
  const selected = c.selection?.kind === 'component' && c.selection.ids.includes(component.id);
  const componentDiagnostics = c.diagnosticsByComponent.get(component.id) ?? [];
  const diagnostics = componentDiagnostics.map((diagnostic) => diagnostic.code);
  const photoresistorPercent = Math.round(
    Math.min(1, Math.max(0, Number(component.stateProperties?.['illumination'] ?? 0.5))) * 100,
  );
  const photoresistorResult =
    component.kind === 'photoresistor'
      ? c.runtimePresentationResultByComponent.get(component.id)
      : undefined;
  const photoresistorLux =
    photoresistorResult?.illuminanceLux ?? photoresistorIlluminanceLux(component);
  const photoresistorResistance =
    photoresistorResult?.effectiveResistanceOhm ?? photoresistorResistanceOhm(component);
  const photoresistorLightText = `${photoresistorLightCondition(
    photoresistorLux,
  )}: ${formatIlluminanceLux(photoresistorLux)}`;
  return (
    <g
      key={component.id}
      className={`${selected ? 'workbench-component-selected' : ''}${
        c.simulationRunning && selected && c.errorDiagnosticComponentIds.has(component.id)
          ? ' workbench-component-diagnostic'
          : ''
      }${c.simulationRunning && component.state ? ' workbench-component-actuator-active' : ''}`}
      data-testid="schematic-component"
      data-component-id={component.id}
      data-kind={component.kind}
      data-presentation-state={
        c.runtimePresentationResultByComponent.get(component.id)?.presentationState
      }
      data-source-operating-mode={
        c.runtimePresentationResultByComponent.get(component.id)?.sourceOperatingMode
      }
      data-component-type={component.componentTypeId}
      data-hit-mask-status={componentHitMaskStatus(entry, baseSize.width, baseSize.height)}
      data-hole-bindings={Object.keys(component.holeBindings ?? {}).length}
      data-hole-ids={Object.entries(component.holeBindings ?? {})
        .map(([pinId, binding]) => `${pinId}:${binding.holeId}`)
        .join(',')}
      data-diagnostics={diagnostics.join(',')}
      data-x={component.position.x}
      data-y={component.position.y}
    >
      {Object.keys(component.holeBindings ?? {}).length > 0 ? (
        <g className="workbench-mounted-leads" pointerEvents="none" aria-hidden="true">
          {Object.keys(component.holeBindings ?? {}).map((terminal) => {
            const physicalPoint = terminalPosition(
              component,
              component.position,
              terminal,
              component.rotation ?? 0,
            );
            const landingPoint = terminalPositionInDocument(document, component, terminal);
            if (!physicalPoint || !landingPoint) return null;
            return (
              <line
                key={terminal}
                className={`workbench-mounted-lead${
                  component.kind === 'source' && terminal === 'BAT+'
                    ? ' positive'
                    : component.kind === 'source' && terminal === 'BAT-'
                      ? ' negative'
                      : ''
                }`}
                data-mounted-terminal={terminal}
                x1={physicalPoint.x}
                y1={physicalPoint.y}
                x2={landingPoint.x}
                y2={landingPoint.y}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </g>
      ) : null}
      <g
        className={`workbench-part${selected ? ' selected' : ''}`}
        transform={componentTransform(component)}
        onPointerDown={(e) => {
          if (isVisibleComponentBody(e, entry, baseSize)) {
            c.startComponentDrag(e, component);
          }
        }}
        onClick={(e) => {
          if (!isVisibleComponentBody(e, entry, baseSize)) return;
          e.stopPropagation();
          c.selectComponent(component.id, e.shiftKey);
        }}
        role="button"
        tabIndex={0}
        aria-label={`${entry.label}. Перетащите для перемещения.`}
        onKeyDown={(e: ReactKeyboardEvent<SVGGElement>) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            c.selectComponent(component.id, e.shiftKey);
          }
        }}
      >
        <rect
          className="workbench-component-body-hit"
          data-hit-surface="owner-alpha-mask"
          x={0}
          y={0}
          width={baseSize.width}
          height={baseSize.height}
          fill="#ffffff"
          fillOpacity={0.001}
          pointerEvents="none"
        />
        <ProductionComponentVisual
          entry={entry}
          component={component}
          width={baseSize.width}
          height={baseSize.height}
          visualState={visualState}
          effectiveBrightness={c.componentLedBrightness(component)}
          effectiveArduinoLActive={c.componentArduinoLActive(component)}
          preparedLedAsset={c.preparedComponentLedAsset(component)}
          committedLedAsset={c.committedComponentLedAsset(component)}
          rollbackLedAsset={c.rollbackComponentLedAsset(component)}
          onLedAssetReadiness={c.onLedAssetReadiness}
          result={c.runtimePresentationResultByComponent.get(component.id)}
          selected={selected}
          selectionOffset={1.6 / c.viewport.zoom}
          simulationRunning={c.simulationRunning}
          simulationTimeMs={c.simulationTimeMs}
          onArduinoReset={
            entry.key === 'arduino-uno' ? () => c.resetArduinoRuntime(component.id) : undefined
          }
          onSwitchActuate={
            c.simulationRunning && component.kind === 'switch'
              ? () => c.toggleComponentState(component.id)
              : undefined
          }
          onMultimeterModeChange={
            entry.key === 'multimeter'
              ? (mode) => c.setMultimeterMeasurementMode(component.id, mode)
              : undefined
          }
          onSupplySwitchAvailability={onSupplySwitchAvailability}
          onRegulatedPowerSupplyChange={
            entry.key === 'regulated-power-supply'
              ? (patch) => c.setRegulatedPowerSupplyControls(component.id, patch)
              : undefined
          }
          onSignalGeneratorChange={
            entry.key === 'signal-generator'
              ? (patch) => c.setSignalGeneratorControls(component.id, patch)
              : undefined
          }
        />
        {component.kind === 'potentiometer' && c.simulationRunning ? (
          <circle
            className="workbench-potentiometer-hit"
            data-hit-surface="potentiometer-knob-face"
            cx={baseSize.width * (71.5 / 144)}
            cy={baseSize.height * (71 / 164)}
            r={Math.min(baseSize.width / 144, baseSize.height / 164) * 71}
            onPointerDown={(event) => c.startPotentiometerControl(event, component)}
            aria-label="Повернуть ручку потенциометра"
          />
        ) : null}
        {component.kind === 'photoresistor' && c.simulationRunning && selected ? (
          <foreignObject
            className="workbench-photoresistor-control-object"
            data-testid="photoresistor-light-control"
            x={(baseSize.width - 150) / 2}
            y={-54}
            width={150}
            height={48}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <label className="workbench-photoresistor-control">
              <span className="workbench-photoresistor-level" aria-hidden="true" />
              <output title={photoresistorLightText}>
                {formatIlluminanceLux(photoresistorLux)}
              </output>
              <span
                className="workbench-photoresistor-range"
                style={
                  {
                    '--photoresistor-position': `${photoresistorPercent}%`,
                    '--photoresistor-thumb-shift': `-${photoresistorPercent}%`,
                    '--photoresistor-fill-adjustment': `${(20 * photoresistorPercent) / 100}px`,
                  } as CSSProperties
                }
              >
                <span className="workbench-photoresistor-rail" aria-hidden="true" />
                <span className="workbench-photoresistor-fill" aria-hidden="true" />
                <span className="workbench-photoresistor-thumb" aria-hidden="true" />
                <input
                  aria-label="Освещённость фоторезистора"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  value={photoresistorPercent}
                  title="Фоновая освещённость"
                  aria-valuetext={`${photoresistorLightText}; сопротивление ${
                    photoresistorResult?.deviceHealth === 'failed_open'
                      ? 'обрыв цепи'
                      : `${Math.round(photoresistorResistance)} Ом`
                  }`}
                  onChange={(event) => {
                    const illumination = Number(event.currentTarget.value) / 100;
                    const preview = {
                      ...component,
                      stateProperties: {
                        ...component.stateProperties,
                        illumination,
                      },
                    };
                    c.setSelectedProperties(
                      { illumination },
                      `Освещённость: ${formatIlluminanceLux(
                        photoresistorIlluminanceLux(preview),
                      )}.`,
                    );
                  }}
                />
              </span>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 1v3M12 20v3M1 12h3M20 12h3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M19.8 4.2l-2.1 2.1M6.3 17.7l-2.1 2.1" />
              </svg>
            </label>
          </foreignObject>
        ) : null}
      </g>
    </g>
  );
}

function InstrumentReadout({
  controller,
  id,
}: {
  controller: ElectronicsWorkbenchController;
  id: string;
}) {
  const c = useCommittedWorkbenchPresentation(controller, (p) => {
    const r = p.resultByComponent.get(id);
    return [
      r?.signalFrequencyHz,
      r?.oscilloscopeFrequencyHz,
      r?.oscilloscopeAmplitudeVpp,
      r?.oscilloscopeTrace?.length,
      r?.frequencyHz,
      r?.soundLevel,
      r?.servoAngleDegrees,
    ].join('/');
  });
  const part = c.document?.components.find((item) => item.id === id);
  const result = c.resultByComponent.get(id);
  if (!result || !part) return null;
  if (
    part.componentTypeId === 'signal-generator' &&
    part.stateProperties?.['outputEnabled'] === true &&
    result.signalFrequencyHz !== undefined
  ) {
    const wave = part.stateProperties?.['waveform'];
    const label =
      wave === 'square' ? 'Импульсы' : wave === 'triangle' ? 'Треугольник' : 'Синусоида';
    return (
      <div className="instrument-readout">
        <svg width="50" height="24" viewBox="0 0 50 24" aria-hidden="true">
          <path
            d={
              wave === 'square'
                ? 'M1 21V3H13V21H25V3H37V21H49'
                : wave === 'triangle'
                  ? 'M1 12L7 3L19 21L31 3L43 21L49 12'
                  : 'M1 12Q7 -6 13 12T25 12T37 12T49 12'
            }
            stroke="#65ead1"
            strokeWidth="2"
            fill="none"
          />
        </svg>
        <span>
          Генератор · {label} · {result.signalFrequencyHz} Гц
        </span>
      </div>
    );
  }
  if (
    part.componentTypeId === 'oscilloscope' &&
    result.oscilloscopeFrequencyHz !== undefined &&
    part.stateProperties?.['displayEnabled'] !== false
  ) {
    return (
      <div className="instrument-readout">
        <b>Осциллограф · {result.oscilloscopeFrequencyHz} Гц</b>
        {result.oscilloscopeAmplitudeVpp !== undefined ? (
          <span>Размах {result.oscilloscopeAmplitudeVpp.toFixed(2)} В</span>
        ) : null}
        {!result.oscilloscopeTrace?.length ? <span>Нет отсчётов для графика</span> : null}
      </div>
    );
  }
  if (part.kind === 'piezo') {
    const on = (result.soundLevel ?? 0) > 0 && (result.frequencyHz ?? 0) > 0;
    return (
      <div className="instrument-readout">
        <b>Пьезо · {on ? Math.round(result.frequencyHz!) + ' Гц' : 'тишина'}</b>
        {on ? (
          <svg viewBox="0 0 62 24" width="62" height="24" aria-hidden="true">
            {[6, 13, 21, 15, 9, 16, 23, 12, 5].map((h, i) => (
              <rect
                key={i}
                x={7 * i}
                width="4"
                rx="2"
                height={h}
                y={(24 - h) / 2}
                fill="currentColor"
              />
            ))}
          </svg>
        ) : null}
      </div>
    );
  }
  if (result.servoAngleDegrees !== undefined)
    return (
      <div className="instrument-readout">
        <b>Сервопривод · {Math.round(result.servoAngleDegrees)}°</b>
      </div>
    );
  return null;
}

export function WorkbenchStage({
  controller: c,
  showGrid,
}: {
  controller: ElectronicsWorkbenchController;
  showGrid: boolean;
}): JSX.Element {
  const document = c.document!;
  const selectedSensor = c.selectedComponent;
  const selectedSensorType = selectedSensor?.componentTypeId;
  const switchClipId = useId().replace(/:/g, '');
  const [liveSupplySwitches, setLiveSupplySwitches] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onSupplySwitchAvailability = useCallback((id: string, available: boolean) => {
    setLiveSupplySwitches((previous) => {
      if (previous.has(id) === available) return previous;
      const next = new Set(previous);
      if (available) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const controllerRef = useRef(c);
  controllerRef.current = c;
  // React delegates wheel passively. Navigation must cancel the native default
  // on this SVG only; rebind after each commit to cover a replaced stage node.
  useLayoutEffect(() => {
    const stage = c.stageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => controllerRef.current.handleWheel(event);
    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  });
  const [, setHitMaskRevision] = useState(0);
  const pointerSequenceRef = useRef(0);
  const lastWireClick = useRef<{
    wireId: string;
    x: number;
    y: number;
    at: number;
    mutationEpoch: number;
    pointerSequence: number;
  } | null>(null);
  const lastVertexClick = useRef<{
    wireId: string;
    vertexIndex: number;
    x: number;
    y: number;
    at: number;
    mutationEpoch: number;
    pointerSequence: number;
  } | null>(null);
  const vertexPress = useRef<{
    pointerId: number;
    wireId: string;
    vertexIndex: number;
    x: number;
    y: number;
    mutationEpoch: number;
    pointerSequence: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    // Count every physical pointer-down in capture order. A wire double-click
    // is valid only when its two wire presses are adjacent in that global
    // sequence. Any toolbar, inspector, canvas, or other-pointer press breaks
    // the pair even if it does not mutate the document.
    const advancePointerSequence = (): void => {
      pointerSequenceRef.current += 1;
    };
    globalThis.document.addEventListener('pointerdown', advancePointerSequence, true);
    return () =>
      globalThis.document.removeEventListener('pointerdown', advancePointerSequence, true);
  }, []);

  function isRepeatedClick(
    previous: { x: number; y: number; at: number } | null,
    event: ReactPointerEvent<SVGElement>,
  ): boolean {
    if (!previous) return false;
    return (
      Date.now() - previous.at <= 420 &&
      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 8
    );
  }

  function handleStagePointerMove(event: ReactPointerEvent<SVGSVGElement>): void {
    const press = vertexPress.current;
    if (
      press?.pointerId === event.pointerId &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8
    ) {
      press.moved = true;
      lastVertexClick.current = null;
    }
    c.handlePointerMove(event);
  }

  function handleStagePointerUp(event: ReactPointerEvent<SVGSVGElement>): void {
    const press = vertexPress.current;
    c.finishPointer(event);
    if (press?.pointerId !== event.pointerId) return;
    vertexPress.current = null;
    lastVertexClick.current =
      !press.moved &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 8 &&
      c.documentMutationEpoch() === press.mutationEpoch
        ? { ...press, at: Date.now() }
        : null;
  }

  function handleStagePointerCancel(event: ReactPointerEvent<SVGSVGElement>): void {
    if (vertexPress.current?.pointerId === event.pointerId) {
      vertexPress.current = null;
      lastVertexClick.current = null;
    }
    c.cancelPointer(event);
  }

  function handleWirePointerDown(
    event: ReactPointerEvent<SVGPathElement>,
    wireId: string,
    segmentIndex?: number,
  ): void {
    // While a new wire is being laid, a click on any existing wire must reach
    // the canvas: it adds a draft bend exactly there, so a route can be drawn
    // along (and onto) other wires. Swallowing the event here made cable
    // management impossible — the bend simply never happened.
    if (c.pendingTerminal) return;
    // Ordinary parts are painted above wires, but their owner artwork uses the
    // alpha-mask fallback rather than a rectangular SVG hit box. Resolve that
    // same alpha silhouette here before a transparent wire target can claim the
    // pointer. Breadboards, Arduino Uno and the regulated supply are excluded:
    // wires are painted above their bodies and remain directly selectable there.
    const foregroundComponent = componentAtClientPoint(event.clientX, event.clientY);
    if (foregroundComponent && !wiresAboveComponentBody(foregroundComponent)) {
      if (event.shiftKey) {
        c.selectComponent(foregroundComponent.id, true);
        event.stopPropagation();
      } else {
        c.startComponentDrag(event, foregroundComponent);
      }
      return;
    }
    if (foregroundComponent?.componentTypeId === 'regulated-power-supply') {
      const ownerAttribute = 'data-component-id';
      const ownerSelector = '[' + ownerAttribute + ']';
      const control = window.document
        .elementsFromPoint(event.clientX, event.clientY)
        .find(
          (element) =>
            element.matches('rect.workbench-regulated-supply-power-switch') &&
            element.closest(ownerSelector)?.getAttribute(ownerAttribute) === foregroundComponent.id,
        );
      const runtimeSelector = '.workbench-regulated-supply-runtime';
      const runtime = control?.closest(runtimeSelector);
      const owner = runtime?.closest(ownerSelector);
      const output = runtime?.getAttribute('data-output-enabled');
      if (
        owner?.getAttribute(ownerAttribute) === foregroundComponent.id &&
        owner.querySelectorAll(runtimeSelector).length === 1 &&
        (output === 'true' || output === 'false')
      ) {
        c.setRegulatedPowerSupplyControls(foregroundComponent.id, {
          outputEnabled: output === 'false',
        });
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    event.stopPropagation();
    const previous = lastWireClick.current;
    const repeated =
      previous?.wireId === wireId &&
      previous.mutationEpoch === c.documentMutationEpoch() &&
      previous.pointerSequence + 1 === pointerSequenceRef.current &&
      isRepeatedClick(previous, event);
    if (repeated) {
      lastWireClick.current = null;
      c.addWireVertexAt(event, wireId);
      return;
    }
    lastWireClick.current = {
      wireId,
      x: event.clientX,
      y: event.clientY,
      at: Date.now(),
      mutationEpoch: c.documentMutationEpoch(),
      pointerSequence: pointerSequenceRef.current,
    };
    if (segmentIndex === undefined) {
      c.setSelection({ kind: 'wire', id: wireId });
      return;
    }
    c.startSegmentDrag(event, wireId, segmentIndex);
  }

  const orderedComponents = breadboardsFirst(document.components);
  useEffect(() => {
    let active = true;
    let refreshFrame: number | null = null;
    const refresh = (): void => {
      if (!active || refreshFrame !== null) return;
      refreshFrame = window.requestAnimationFrame(() => {
        refreshFrame = null;
        if (active) setHitMaskRevision((revision) => revision + 1);
      });
    };
    const entries = new Map<
      string,
      { entry: NonNullable<ReturnType<typeof catalogEntry>>; width: number; height: number }
    >();
    for (const component of document.components) {
      if (component.kind === 'wire') continue;
      const entry = catalogEntry(component);
      if (!entry?.asset || entry.key === SPST_COMPONENT_TYPE) continue;
      const size = renderedSize(entry, 0);
      entries.set(
        `${entry.key}|${entry.asset}|${entry.assetFit ?? 'meet'}|${size.width}|${size.height}`,
        {
          entry,
          width: size.width,
          height: size.height,
        },
      );
    }
    const consumers = [...entries.values()].map(({ entry, width, height }) => {
      const prepare = async (retryFailed = false): Promise<boolean> => {
        await preloadComponentHitMask(entry, width, height, retryFailed);
        refresh();
        return componentHitMaskStatus(entry, width, height) === 'ready';
      };
      const recovery = createQuietAssetRecovery(() => prepare(true), entry.asset);
      return {
        start: (retryFailed = false): void => {
          if (recovery.permanent()) return;
          void prepare(retryFailed).then((ready) => {
            if (!active) return;
            if (ready) recovery.recovered();
            else recovery.failed();
          });
        },
        cancel: recovery.cancel,
      };
    });
    const retry = (): void => consumers.forEach((consumer) => consumer.start(true));
    const retryWhenVisible = (): void => {
      if (!window.document.hidden) retry();
    };
    consumers.forEach((consumer) => consumer.start());
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    window.document.addEventListener('visibilitychange', retryWhenVisible);
    return () => {
      active = false;
      consumers.forEach((consumer) => consumer.cancel());
      if (refreshFrame !== null) window.cancelAnimationFrame(refreshFrame);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      window.document.removeEventListener('visibilitychange', retryWhenVisible);
    };
  }, [document.components]);

  function componentAtClientPoint(clientX: number, clientY: number) {
    const stage = c.stageRef.current;
    if (!stage) return null;
    for (const component of [...orderedComponents].reverse()) {
      if (component.kind === 'wire') continue;
      const entry = catalogEntry(component);
      if (!entry?.asset) continue;
      const part = stage.querySelector<SVGGElement>(
        `[data-component-id="${CSS.escape(component.id)}"] > .workbench-part`,
      );
      if (!part) continue;
      const size = renderedSize(entry, 0);
      if (componentBodyContainsClientPoint(part, clientX, clientY, entry, size)) return component;
    }
    return null;
  }

  function handleStagePointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    const target = event.target as Element;
    if (
      event.button === 0 &&
      !c.pendingTerminal &&
      (target === event.currentTarget || target.classList.contains('workbench-grid-hit'))
    ) {
      const component = componentAtClientPoint(event.clientX, event.clientY);
      if (component) {
        if (event.shiftKey) {
          c.selectComponent(component.id, true);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        c.startComponentDrag(event, component);
        return;
      }
    }
    c.startPan(event);
  }
  const selectedWire =
    c.selection?.kind === 'wire'
      ? document.connections.find((wire) => wire.id === c.selection?.id)
      : null;
  const selectedWireFromComponent = selectedWire
    ? document.components.find((item) => item.id === selectedWire.from.componentId)
    : null;
  const selectedWireToComponent = selectedWire
    ? document.components.find((item) => item.id === selectedWire.to.componentId)
    : null;
  const selectedWireFrom =
    selectedWire && selectedWireFromComponent
      ? terminalPositionInDocument(document, selectedWireFromComponent, selectedWire.from.terminal)
      : null;
  const selectedWireTo =
    selectedWire && selectedWireToComponent
      ? terminalPositionInDocument(document, selectedWireToComponent, selectedWire.to.terminal)
      : null;
  const routedWires = document.connections.flatMap((wire) => {
    const fromComponent = document.components.find((item) => item.id === wire.from.componentId);
    const toComponent = document.components.find((item) => item.id === wire.to.componentId);
    if (!fromComponent || !toComponent) return [];
    const from = terminalPositionInDocument(document, fromComponent, wire.from.terminal);
    const to = terminalPositionInDocument(document, toComponent, wire.to.terminal);
    if (!from || !to) return [];
    const selected = c.selection?.kind === 'wire' && c.selection.id === wire.id;
    const displayedFrom =
      selected && c.reconnectEndpoint === 'from' && c.wirePreviewEnd ? c.wirePreviewEnd : from;
    const displayedTo =
      selected && c.reconnectEndpoint === 'to' && c.wirePreviewEnd ? c.wirePreviewEnd : to;
    return [
      {
        wire,
        selected,
        points: wirePoints(displayedFrom, displayedTo, wire.vertices),
        path: roundedWirePath(wirePoints(displayedFrom, displayedTo, wire.vertices)),
      },
    ];
  });
  const bodyPaintOrder = [
    ...orderedComponents.filter(wiresAboveComponentBody),
    ...orderedComponents.filter((part) => part.kind !== 'wire' && !wiresAboveComponentBody(part)),
  ];
  const { switchClips, hitDomain } = computeSupplySwitchClipGeometry({
    bodyPaintOrder,
    liveSupplySwitches,
    pendingTerminal: c.pendingTerminal,
    hitDomainPoints: routedWires.flatMap(({ points }) => points),
    viewBox: c.viewBox,
    stageBounds: c.stageRef.current?.getBoundingClientRect(),
    projectPoint: paintedComponentPoint,
    projectBounds: paintedComponentBounds,
  });
  const badgeGeometry = diagnosticBadgeGeometry(c.viewport.zoom);
  const motorReadouts = <MotorReadouts controller={c} components={orderedComponents} />;
  // One compact marker per component renders above wires. Detailed values stay
  // in the existing I inspector; the canvas deliberately has no tooltip card.
  const diagnosticIndicators = (
    <WorkbenchDiagnosticIndicators controller={c} components={orderedComponents} />
  );
  const unsupportedModelIndicators = orderedComponents
    .filter((component) => component.kind !== 'wire')
    .map((component) => {
      const entry = catalogEntry(component);
      if (!entry?.asset || !entry.terminals || entry.simulationSupported || !entry.blockReason)
        return null;
      const baseSize = renderedSize(entry, 0);
      const bounds = renderedSize(entry, component.rotation ?? 0);
      const paintedBounds = paintedComponentBounds(
        component,
        baseSize,
        bounds,
        componentAssetVisibleBounds(entry, baseSize.width, baseSize.height),
      );
      const badgeAnchor = topRightBadgeAnchor(paintedBounds, badgeGeometry.radius);
      const warningText = entry.blockReason;
      return (
        <g
          key={`unsupported:${component.id}`}
          transform={`translate(${badgeAnchor.x} ${badgeAnchor.y})`}
          data-testid="component-model-warning"
          data-screen-upright="true"
          data-anchor="owner-alpha-top-right"
          data-component-id={component.id}
          data-component-type={component.componentTypeId}
        >
          <g
            className="workbench-component-diagnostic-indicator workbench-component-model-warning"
            pointerEvents="all"
            role="img"
            tabIndex={0}
            aria-label={warningText}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              c.selectComponent(component.id, event.shiftKey);
            }}
          >
            <circle r={badgeGeometry.radius} vectorEffect="non-scaling-stroke" />
            <text y={badgeGeometry.textBaseline} fontSize={badgeGeometry.fontSize}>
              !
            </text>
          </g>
        </g>
      );
    });
  function renderComponentBody(component: SchematicComponent): JSX.Element {
    return (
      <WorkbenchComponentBody
        key={component.id}
        controller={c}
        component={component}
        onSupplySwitchAvailability={onSupplySwitchAvailability}
      />
    );
  }

  function renderComponentTerminalOverlay(component: SchematicComponent): JSX.Element | null {
    const entry = catalogEntry(component);
    if (!entry?.asset || !entry.terminals) return null;
    const selected = c.selection?.kind === 'component' && c.selection.ids.includes(component.id);
    if (component.kind === 'breadboard') {
      return (
        <BreadboardTerminalOverlay
          key={'terminals:' + component.id}
          component={component}
          label={entry.label}
          selected={selected}
          hidden={Boolean(c.draggingComponents)}
          pendingHoleId={
            c.pendingTerminal?.componentId === component.id ? c.pendingTerminal.terminal : null
          }
          dropHoleId={
            c.reconnectHover?.componentId === component.id ? c.reconnectHover.terminal : null
          }
          controllerRef={controllerRef}
        />
      );
    }
    return (
      <g
        key={'terminals:' + component.id}
        className={selected ? 'workbench-component-selected' : undefined}
        data-testid="component-terminal-overlay"
        data-component-id={component.id}
        data-kind={component.kind}
      >
        {(component.componentTypeId === 'l298n-motor-driver'
          ? (component.pinIds ?? Object.keys(entry.terminals))
          : Object.keys(entry.terminals)
        ).map((terminal) => {
          if (component.holeBindings?.[terminal]) return null;
          if (!entry.terminals[terminal] && !l298nExternalEnablePad(component, terminal))
            return null;
          const terminalSpec = entry.terminals[terminal] ?? { label: terminal };
          const point = terminalPosition(
            component,
            component.position,
            terminal,
            component.rotation ?? 0,
          );
          if (!point) return null;
          const dropTarget =
            c.reconnectHover?.componentId === component.id &&
            c.reconnectHover.terminal === terminal;
          const pending =
            (c.pendingTerminal?.componentId === component.id &&
              c.pendingTerminal.terminal === terminal) ||
            dropTarget;
          const connected = c.terminalConnectionCount(component.id, terminal) > 0;
          const terminalHitRadius = TERMINAL_HIT_RADIUS;
          return (
            <g
              key={terminal}
              className={`workbench-terminal${pending ? ' pending' : ''}${
                dropTarget ? ' drop-target' : ''
              }${connected ? ' connected' : ''}`}
              transform={`translate(${point.x} ${point.y})`}
              data-connected={connected ? 'true' : 'false'}
            >
              <rect
                className="workbench-terminal-hit"
                x={-terminalHitRadius}
                y={-terminalHitRadius}
                width={terminalHitRadius * 2}
                height={terminalHitRadius * 2}
                rx={TERMINAL_HIT_CORNER_RADIUS}
                data-terminal-component-id={component.id}
                data-terminal-id={terminal}
                onPointerDown={(event) => c.startWireTerminalPointer(event, component.id, terminal)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!c.consumeTerminalClick(event.detail)) {
                    c.clickTerminal(component.id, terminal, event.shiftKey, {
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }
                }}
                role="button"
                tabIndex={0}
                aria-label={`${entry.label}: вывод ${terminalSpec.label}, ${
                  connected ? 'подключён' : 'свободен'
                }`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    c.clickTerminal(component.id, terminal);
                  }
                }}
              />
              <rect
                className="workbench-terminal-dot"
                x={-TERMINAL_MARKER_SIZE / 2}
                y={-TERMINAL_MARKER_SIZE / 2}
                width={TERMINAL_MARKER_SIZE}
                height={TERMINAL_MARKER_SIZE}
                rx={1}
              />
              {(() => {
                const label = terminalSpec.label;
                const tooltip = tooltipPlacement(label, point, c.viewBox, c.viewport.zoom);
                return (
                  <g className="workbench-terminal-tooltip">
                    <text
                      x={tooltip.x + tooltip.width / 2}
                      y={tooltip.textY}
                      fontSize={12 / c.viewport.zoom}
                    >
                      {label}
                    </text>
                  </g>
                );
              })()}
            </g>
          );
        })}
      </g>
    );
  }

  const alignmentGuideAxes = c.wireGuide ? wireGuideAxes(c.wireGuide) : [];
  const placementEntry =
    c.catalogPlacement?.mode === 'keyboard'
      ? catalogEntry(c.catalogPlacement.componentTypeId)
      : null;

  return (
    <section className="workbench-stage" aria-label="Рабочее поле электронной схемы">
      <PickedUpPart controller={c} />
      {c.simulationRunning && (
        <div className="instrument-readouts">
          {document.components
            .filter(
              (part) =>
                part.kind === 'piezo' ||
                part.componentTypeId === 'signal-generator' ||
                part.componentTypeId === 'oscilloscope' ||
                part.componentTypeId === 'servo-motor',
            )
            .slice(0, 3)
            .map((part) => (
              <InstrumentReadout key={part.id} controller={c} id={part.id} />
            ))}
        </div>
      )}
      <svg
        ref={c.stageRef}
        className={`workbench-canvas${c.panning ? ' panning' : ''}${
          c.pendingTerminal || c.reconnectEndpoint ? ' wiring' : ''
        }${c.catalogPlacement ? ' placing' : ''}`}
        viewBox={`${c.viewBox.x} ${c.viewBox.y} ${c.viewBox.width} ${c.viewBox.height}`}
        preserveAspectRatio="xMidYMid slice"
        onPointerDownCapture={(event) => {
          if ((event.target as Element).closest('[data-testid="ultrasonic-target"]')) return;
          c.beginStagePointer(event);
        }}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerCancel}
      >
        <defs>
          {switchClips.map((hole, index) => (
            <clipPath
              key={index}
              id={`${switchClipId}-supply-${index}`}
              clipPathUnits="userSpaceOnUse"
            >
              <path
                clipPath={index ? `url(#${switchClipId}-supply-${index - 1})` : undefined}
                clipRule="evenodd"
                d={`M ${hitDomain!.minX} ${hitDomain!.minY} H ${hitDomain!.maxX} V ${hitDomain!.maxY} H ${hitDomain!.minX} Z ${hole.path}`}
              />
            </clipPath>
          ))}
          <pattern id="asa-grid-small" width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M20 0H0V20" fill="none" stroke="#eceff2" strokeWidth="0.8" />
          </pattern>
          <pattern id="asa-grid-large" width="100" height="100" patternUnits="userSpaceOnUse">
            <rect width="100" height="100" fill="url(#asa-grid-small)" />
            <path d="M100 0H0V100" fill="none" stroke="#dfe3e7" strokeWidth="1" />
          </pattern>
        </defs>
        <rect
          className="workbench-grid-hit"
          x="-4000"
          y="-3000"
          width="9000"
          height="7000"
          fill={showGrid ? 'url(#asa-grid-large)' : '#f4f5f6'}
        />
        <g data-testid="breadboard-body-layer">
          {orderedComponents
            .filter(wiresAboveComponentBody)
            .map((component) => renderComponentBody(component))}
        </g>
        {/* Wire hit geometry shares the saved-wire paint layer. Ordinary
            components are painted later, so an invisible wire target cannot
            steal input where the wire is visually hidden beneath a part. */}
        <g
          className="workbench-wire-layer workbench-wire-hit-layer"
          clipPath={
            switchClips.length
              ? `url(#${switchClipId}-supply-${switchClips.length - 1})`
              : undefined
          }
        >
          {routedWires.map(({ wire, path }) => (
            <path
              key={wire.id}
              data-testid="wire-hit"
              data-wire-id={wire.id}
              className="workbench-wire-hit"
              d={path}
              vectorEffect="non-scaling-stroke"
              onPointerDown={(event) => handleWirePointerDown(event, wire.id)}
              onClick={(event) => event.stopPropagation()}
            />
          ))}
          {routedWires.flatMap(({ wire, points }) =>
            points.slice(0, -1).map((start, segmentIndex) => {
              const end = points[segmentIndex + 1];
              if (!end) return null;
              const horizontal = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
              return (
                <path
                  key={`${wire.id}-segment-${segmentIndex}`}
                  data-testid="wire-segment"
                  data-wire-id={wire.id}
                  data-wire-segment-index={segmentIndex}
                  className={`workbench-wire-segment-hit ${horizontal ? 'horizontal' : 'vertical'}`}
                  d={`M ${start.x} ${start.y} L ${end.x} ${end.y}`}
                  vectorEffect="non-scaling-stroke"
                  onPointerDown={(event) => handleWirePointerDown(event, wire.id, segmentIndex)}
                  onClick={(event) => event.stopPropagation()}
                />
              );
            }),
          )}
        </g>
        <g className="workbench-wire-layer workbench-wire-overlay" data-testid="wire-layer">
          {routedWires.map(({ wire, path, selected }) => {
            return (
              <g key={wire.id} data-wire-id={wire.id}>
                {/* No non-scaling-stroke on the wire itself. A wire is a physical
                    object: zoom in and it should thicken along with the parts it
                    connects. Pinning its width to screen pixels made it look like
                    a hair stretched across magnified components. The hit path
                    keeps a constant screen width, because that one is a target for
                    the pointer rather than a thing being looked at. */}
                {selected ? <path className="workbench-wire-selection" d={path} /> : null}
                <path
                  data-testid="schematic-wire"
                  data-wire-id={wire.id}
                  className="workbench-wire"
                  d={path}
                  stroke={wire.color ?? DEFAULT_WIRE_COLOR}
                  pointerEvents="none"
                />
              </g>
            );
          })}
          {c.pendingStart && c.wirePreviewEnd ? (
            <path
              className="workbench-wire-preview"
              d={roundedWirePath(
                wirePoints(c.pendingStart, c.wirePreviewEnd, c.wirePreviewVertices),
              )}
              stroke={c.activeWireColor}
            />
          ) : null}
        </g>
        {/* A mounted rigid body must receive pointer input over the board hole
            targets beneath it. Exposed holes remain available around the body. */}
        <g data-testid="breadboard-terminal-overlay-layer">
          {orderedComponents
            .filter((component) => component.kind === 'breadboard')
            .map((component) => renderComponentTerminalOverlay(component))}
        </g>
        <g data-testid="component-body-layer">
          {orderedComponents
            .filter((component) => component.kind !== 'wire' && !wiresAboveComponentBody(component))
            .map((component) => renderComponentBody(component))}
        </g>
        <g data-testid="terminal-overlay-layer">
          {orderedComponents
            .filter((component) => component.kind !== 'wire' && component.kind !== 'breadboard')
            .map((component) => renderComponentTerminalOverlay(component))}
        </g>
        <g
          className="workbench-wire-layer workbench-wire-editor-layer"
          data-testid="wire-editor-layer"
        >
          {routedWires.map(({ wire, selected }) => (
            <g key={wire.id} data-wire-id={wire.id}>
              {selected
                ? (wire.vertices ?? []).map((vertex, index) => (
                    <circle
                      key={`${wire.id}-vertex-${index}`}
                      className={`workbench-wire-vertex${
                        c.selection?.kind === 'wire' &&
                        c.selection.id === wire.id &&
                        c.selection.vertexIndex === index
                          ? ' active'
                          : ''
                      }`}
                      cx={vertex.x}
                      cy={vertex.y}
                      r={4.5 / c.viewport.zoom}
                      fill={wire.color ?? DEFAULT_WIRE_COLOR}
                      data-testid="wire-vertex"
                      data-wire-id={wire.id}
                      data-wire-vertex-index={index}
                      onClick={(event) => event.stopPropagation()}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        const previous = lastVertexClick.current;
                        const repeated =
                          previous?.wireId === wire.id &&
                          previous.vertexIndex === index &&
                          previous.mutationEpoch === c.documentMutationEpoch() &&
                          previous.pointerSequence + 1 === pointerSequenceRef.current &&
                          isRepeatedClick(previous, event);
                        lastVertexClick.current = null;
                        if (repeated) {
                          c.removeWireVertexAt(wire.id, index);
                          return;
                        }
                        vertexPress.current = {
                          pointerId: event.pointerId,
                          wireId: wire.id,
                          vertexIndex: index,
                          x: event.clientX,
                          y: event.clientY,
                          mutationEpoch: c.documentMutationEpoch(),
                          pointerSequence: pointerSequenceRef.current,
                          moved: false,
                        };
                        c.startVertexDrag(event, wire.id, index);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Delete' || event.key === 'Backspace') {
                          event.preventDefault();
                          event.stopPropagation();
                          c.removeWireVertexAt(wire.id, index);
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`Изгиб провода ${index + 1}`}
                    />
                  ))
                : null}
            </g>
          ))}
          {alignmentGuideAxes.map((axis, index) => (
            <line
              key={`${axis.orientation}:${axis.coordinate}:${index}`}
              className="workbench-wire-guide"
              data-testid="wire-alignment-guide"
              data-guide-axis={axis.orientation}
              x1={axis.orientation === 'horizontal' ? c.viewBox.x : axis.coordinate}
              y1={axis.orientation === 'horizontal' ? axis.coordinate : c.viewBox.y}
              x2={
                axis.orientation === 'horizontal' ? c.viewBox.x + c.viewBox.width : axis.coordinate
              }
              y2={
                axis.orientation === 'horizontal' ? axis.coordinate : c.viewBox.y + c.viewBox.height
              }
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          ))}
        </g>
        {selectedWire && selectedWireFrom && selectedWireTo ? (
          <g className="workbench-wire-control-layer" data-testid="wire-control-layer">
            {(
              [
                ['from', selectedWireFrom],
                ['to', selectedWireTo],
              ] as const
            ).map(([endpoint, point]) => {
              // The endpoint in hand travels with the pointer instead of
              // sitting on the old contact — the old dot was reading as if the
              // wire were still attached there.
              const displayed =
                c.reconnectEndpoint === endpoint && c.wirePreviewEnd ? c.wirePreviewEnd : point;
              return (
                <g key={endpoint} data-wire-endpoint-control={endpoint}>
                  <circle
                    className="workbench-wire-endpoint-hit"
                    data-testid="wire-endpoint"
                    data-wire-id={selectedWire.id}
                    data-wire-endpoint={endpoint}
                    cx={displayed.x}
                    cy={displayed.y}
                    r={WIRE_ENDPOINT_HIT_RADIUS}
                    pointerEvents={c.reconnectEndpoint === endpoint ? 'none' : undefined}
                    onPointerDown={(event) => c.startEndpointDrag(event, selectedWire.id, endpoint)}
                    role="button"
                    tabIndex={0}
                    aria-label={endpoint === 'from' ? 'Начало провода' : 'Конец провода'}
                  />
                  <circle
                    className="workbench-wire-endpoint"
                    data-testid="wire-endpoint-visible"
                    data-wire-id={selectedWire.id}
                    data-wire-endpoint={endpoint}
                    cx={displayed.x}
                    cy={displayed.y}
                    r={WIRE_ENDPOINT_VISIBLE_RADIUS}
                    fill={selectedWire.color ?? '#e3212b'}
                    pointerEvents="none"
                    aria-hidden="true"
                  />
                </g>
              );
            })}
          </g>
        ) : null}
        {c.marquee ? (
          <rect
            className="workbench-marquee"
            x={Math.min(c.marquee.start.x, c.marquee.current.x)}
            y={Math.min(c.marquee.start.y, c.marquee.current.y)}
            width={Math.abs(c.marquee.current.x - c.marquee.start.x)}
            height={Math.abs(c.marquee.current.y - c.marquee.start.y)}
          />
        ) : null}
        {c.annotations ? (
          <CanvasAnnotationLayer controller={c.annotations} toWorld={c.annotationWorldPoint} />
        ) : null}
        {selectedSensor &&
        (selectedSensorType === 'ultrasonic-hc-sr04' ||
          selectedSensorType === 'ultrasonic-sensor') ? (
          <UltrasonicTargetOverlay
            key={selectedSensor.id + String(c.simulationRunning)}
            controller={c}
            component={selectedSensor}
            componentTypeId={selectedSensorType}
            isolated={
              Object.keys(selectedSensor.holeBindings ?? {}).length === 0 &&
              !document.connections.some(
                ({ from, to }) =>
                  from.componentId === selectedSensor.id || to.componentId === selectedSensor.id,
              )
            }
          />
        ) : null}
        <g className="workbench-diagnostic-layer" data-testid="diagnostic-layer">
          <g className="workbench-stage-readout-layer" pointerEvents="none">
            {motorReadouts}
          </g>
          {diagnosticIndicators}
          {unsupportedModelIndicators}
        </g>
      </svg>
      {c.annotations ? <CanvasAnnotationEditor controller={c.annotations} /> : null}
      {placementEntry ? (
        <div className="workbench-placement">
          <p role="status">
            <strong>{placementEntry.label}</strong>
            Выберите место на поле.
          </p>
          <button
            type="button"
            aria-label="Отменить размещение"
            onClick={() => c.cancelFamilyPlacement()}
          >
            Отменить
          </button>
        </div>
      ) : null}
      {!placementEntry &&
      document.components.filter((item) => item.kind !== 'wire').length === 0 ? (
        <div className="workbench-empty-stage">
          <CircuitIcon />
          <h2>Рабочее поле пустое</h2>
          <p>Перетащите компоненты из библиотеки или нажмите на карточку компонента.</p>
        </div>
      ) : null}
      <div className="workbench-stage-controls">
        <button type="button" onClick={c.fitScene} aria-label="Подогнать проект">
          <FitIcon />
        </button>
        <button
          className="workbench-stage-zoom-step"
          type="button"
          onClick={() => c.zoomBy(1.18)}
          aria-label="Увеличить масштаб"
        >
          <ZoomInIcon />
        </button>
        <button
          className="workbench-stage-zoom-step"
          type="button"
          onClick={() => c.zoomBy(0.85)}
          aria-label="Уменьшить масштаб"
        >
          <ZoomOutIcon />
        </button>
        <span aria-label={`Масштаб ${Math.round(c.viewport.zoom * 100)} процентов`}>
          {Math.round(c.viewport.zoom * 100)}%
        </span>
      </div>
    </section>
  );
}
