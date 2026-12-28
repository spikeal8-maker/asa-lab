import { useMemo, useSyncExternalStore } from 'react';
import type { SolveResult } from '../api';
import type { NativeOpticalPresentation } from './native-optical-presentation';
import { diagnosticsGroupedByComponent } from './diagnostic-presentation';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

const idleSubscribe = () => () => {};
const emptyObservation = () => null;
export function useCommittedObservation(presentation: NativeOpticalPresentation | null) {
  return useSyncExternalStore(
    presentation?.subscribeCommitted ?? idleSubscribe,
    presentation?.getCommittedSnapshot ?? emptyObservation,
    emptyObservation,
  );
}

function projectResult(result: SolveResult | null) {
  const diagnosticsByComponent = diagnosticsGroupedByComponent(result?.diagnostics ?? []);
  const resultByComponent = new Map(
    (result?.components ?? []).map((item) => [item.componentId, item]),
  );
  return {
    resultByComponent,
    runtimePresentationResultByComponent: resultByComponent,
    diagnosticsByComponent,
    errorDiagnosticComponentIds: new Set(
      [...diagnosticsByComponent]
        .filter(([, items]) => items.some((item) => item.severity === 'error'))
        .map(([id]) => id),
    ),
  };
}
// Weak ownership retires projections with their results; every mounted consumer
// shares the same maps rather than rebuilding the circuit once per component.
const projections = new WeakMap<SolveResult, ReturnType<typeof projectResult>>();
const emptyProjection = projectResult(null);
export function committedResultProjection(result: SolveResult | null) {
  if (!result) return emptyProjection;
  let projection = projections.get(result);
  if (!projection) {
    projection = projectResult(result);
    projections.set(result, projection);
  }
  return projection;
}

export type CommittedPresentationController = Pick<
  ElectronicsWorkbenchController,
  | 'nativeOpticalPresentation'
  | 'simulationRunning'
  | 'resultByComponent'
  | 'runtimePresentationResultByComponent'
  | 'diagnosticsByComponent'
  | 'errorDiagnosticComponentIds'
>;

// One immutable workbench controller and one committed frame are shared by
// every body in the stage. Copy the controller once per pair, not once per part.
const presented = new WeakMap<
  CommittedPresentationController,
  { projection: ReturnType<typeof projectResult>; controller: CommittedPresentationController }
>();

function withProjection<T extends CommittedPresentationController>(
  controller: T,
  projection: ReturnType<typeof projectResult>,
): T {
  const held = presented.get(controller);
  if (held?.projection === projection) return held.controller as T;
  const next = { ...controller, ...projection };
  presented.set(controller, { projection, controller: next });
  return next;
}

export function useCommittedWorkbenchPresentation<T extends CommittedPresentationController>(
  controller: T,
  select?: (projection: ReturnType<typeof projectResult>) => string,
): T {
  const presentation = controller.simulationRunning ? controller.nativeOpticalPresentation : null;
  const getSnapshot = () => {
    const result = presentation?.getCommittedSnapshot()?.result ?? null;
    return select ? select(committedResultProjection(result)) : result;
  };
  useSyncExternalStore(
    presentation?.subscribeCommitted ?? idleSubscribe,
    getSnapshot,
    emptyObservation,
  );
  const projection = committedResultProjection(
    presentation?.getCommittedSnapshot()?.result ?? null,
  );
  return useMemo(
    () => (!presentation ? controller : withProjection(controller, projection)),
    [controller, presentation, projection],
  );
}

export type WorkbenchDiagnosticIndicatorsController = CommittedPresentationController &
  Pick<
    ElectronicsWorkbenchController,
    | 'diagnosticsByComponent'
    | 'errorDiagnosticComponentIds'
    | 'runtimePresentationResultByComponent'
    | 'selectComponent'
    | 'simulationRunning'
    | 'viewport'
  >;

export type WorkbenchComponentBodyController = CommittedPresentationController &
  Pick<
    ElectronicsWorkbenchController,
    | 'committedComponentLedAsset'
    | 'componentArduinoLActive'
    | 'componentLedBrightness'
    | 'componentVisualState'
    | 'diagnosticsByComponent'
    | 'document'
    | 'errorDiagnosticComponentIds'
    | 'onLedAssetReadiness'
    | 'preparedComponentLedAsset'
    | 'resetArduinoRuntime'
    | 'rollbackComponentLedAsset'
    | 'runtimePresentationResultByComponent'
    | 'selectComponent'
    | 'selection'
    | 'setMultimeterMeasurementMode'
    | 'setRegulatedPowerSupplyControls'
    | 'setSelectedProperties'
    | 'setSignalGeneratorControls'
    | 'simulationRunning'
    | 'simulationTimeMs'
    | 'startComponentDrag'
    | 'startPotentiometerControl'
    | 'toggleComponentState'
    | 'viewport'
  >;

export type WorkbenchInspectorController = CommittedPresentationController &
  Pick<
    ElectronicsWorkbenchController,
    | 'beginReconnect'
    | 'diagnosticsByComponent'
    | 'document'
    | 'libraryOpen'
    | 'removeSelection'
    | 'removeWireBends'
    | 'resetArduinoRuntime'
    | 'resultByComponent'
    | 'selectedComponent'
    | 'selectedEntry'
    | 'selectedFamily'
    | 'selectedWire'
    | 'selection'
    | 'setRegulatedPowerSupplyControls'
    | 'setSelectedMotorShaftLocked'
    | 'setSelectedProperties'
    | 'setSelectedL298nJumper'
    | 'setSelectedState'
    | 'setSelectedVariant'
    | 'setSelectedWiper'
    | 'setSignalGeneratorControls'
    | 'setWireColor'
    | 'simulationRunning'
    | 'terminalConnectionCount'
    | 'terminalConnectionLabel'
    | 'updateSelectedName'
    | 'updateSelectedResistanceValue'
    | 'updateSelectedValue'
  >;
