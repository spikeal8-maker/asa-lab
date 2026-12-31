import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  arduinoSerialIndicator,
  LedBodyRequests,
  ProductionComponentVisual as Visual,
} from './ProductionComponentVisual';
import {
  committedResultProjection,
  useCommittedObservation,
} from './committed-result-presentation';
import { isLineSensorType } from './line-sensor';
import {
  EMPTY_NATIVE_OPTICAL_SNAPSHOT,
  NativeOpticalPresentation,
} from './native-optical-presentation';
const OwnerVisual = memo(Visual);
const Context = createContext<NativeOpticalPresentation | null>(null);
const idleSubscribe = () => () => {};
const idleSnapshot = () => EMPTY_NATIVE_OPTICAL_SNAPSHOT;
export function NativeOpticalProvider({
  port,
  children,
}: {
  readonly port: NativeOpticalPresentation;
  readonly children?: ReactNode;
}) {
  const snapshot = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  useLayoutEffect(() => {
    port.afterLayout(snapshot);
  }, [port, snapshot]);
  return <Context.Provider value={port}>{children}</Context.Provider>;
}
/** Visual leaves subscribe: the Stage and its editor do not reconcile for a frame. */
export function ProductionComponentVisual(props: ComponentProps<typeof OwnerVisual>) {
  const port = useContext(Context);
  const componentId = props.component.id;
  const nativeKind = [
    'led-5mm',
    'arduino-uno',
    'servo-motor',
    'seven-segment-display',
    'multimeter',
    'regulated-power-supply',
    'signal-generator',
    'oscilloscope',
  ].indexOf(props.entry.key);
  const committedOnly = nativeKind >= 4 || nativeKind === 2;
  const opticalPort = props.simulationRunning && nativeKind >= 0 ? port : null;
  const participant = committedOnly ? null : opticalPort;
  const confirmed = useCommittedObservation(committedOnly ? opticalPort : null);
  const snapshot = useSyncExternalStore(
    participant?.subscribe ?? idleSubscribe,
    participant?.getSnapshot ?? idleSnapshot,
    idleSnapshot,
  );
  useLayoutEffect(() => {
    if (participant) return participant.rendered(componentId, snapshot);
    return undefined;
  }, [participant, componentId, snapshot]);
  const asset = snapshot.preparation?.assets.get(componentId);
  const token = snapshot.preparation?.token;
  const committed = snapshot.observation?.ledAssets.get(componentId);
  const rollback = snapshot.rollback?.get(componentId);
  const body = useMemo(
    () =>
      nativeKind === 0 && opticalPort
        ? { prepared: asset && token ? { token, asset } : undefined, committed, rollback }
        : null,
    [nativeKind, opticalPort, asset, token, committed, rollback],
  );
  // Keep the mounted body and its actual nodes across Run/Stop. The parent
  // layout receipt above is required on every snapshot, even for a held LED.
  if (!opticalPort) {
    if (nativeKind === 0)
      return (
        <LedBodyRequests.Provider value={null}>
          <OwnerVisual {...props} />
        </LedBodyRequests.Provider>
      );
    // These bodies depend on the component, controls and selection only. Drop
    // frame props so an unrelated knob turn can reuse the mounted artwork.
    // Line probes share the potentiometer model but display the loaded signal.
    const { key, familyId } = props.entry;
    if (
      props.component.kind === 'breadboard' ||
      key === 'resistor-axial' ||
      key === 'transistor-npn' ||
      key === 'button-tactile-6mm' ||
      (key === 'potentiometer' && !isLineSensorType(familyId))
    )
      return (
        <OwnerVisual
          {...props}
          result={undefined}
          simulationTimeMs={0}
          onLedAssetReadiness={undefined}
        />
      );
    return nativeKind >= 0 ? <OwnerVisual {...props} /> : <CommittedComponentVisual {...props} />;
  }
  // Servo and raw display follow committed physics without waiting for an editor render.
  // Proposed optical frames still belong to the LED/native-asset commit barrier.
  const observation = committedOnly
    ? confirmed
    : nativeKind === 3 && !snapshot.observation?.frame.sevenSegmentBrightness?.has(componentId)
      ? snapshot.committed
      : snapshot.observation;
  const result = opticalPort.resultMap(observation).get(componentId);
  const optical = observation?.frame.brightness.get(componentId);
  // A held Uno observation still participates in the parent layout
  // receipt, but only a change to the lamps needs to redraw the board.
  if (props.entry.key === 'arduino-uno')
    return (
      <OwnerVisual
        {...props}
        effectiveArduinoLActive={
          observation?.frame.arduinoLStates.get(componentId) ??
          Number(result?.terminalVoltages['d13'] ?? 0) >= 2.5
        }
        serialIndicator={arduinoSerialIndicator((observation?.frame.atMicroseconds ?? 0) / 1000)}
      />
    );
  let visualState = props.visualState;
  if (props.component.kind === 'led') {
    visualState =
      result?.presentationState === 'failed' ||
      result?.deviceHealth === 'failed_open' ||
      result?.damageState === 'failed'
        ? 'burned'
        : result?.junctionState === 'reverse_blocking'
          ? 'reverse'
          : result?.presentationState === 'destructive'
            ? 'overcurrent'
            : (optical ?? result?.brightness ?? 0) > 0
              ? 'lit'
              : 'off';
  }
  if (nativeKind === 0)
    return (
      <LedBodyRequests.Provider value={body}>
        <OwnerVisual
          {...props}
          visualState={visualState}
          effectiveBrightness={optical ?? result?.brightness ?? 0}
        />
      </LedBodyRequests.Provider>
    );
  return (
    <OwnerVisual
      {...props}
      result={result}
      visualState={visualState}
      simulationTimeMs={(observation?.frame.atMicroseconds ?? 0) / 1000}
      effectiveBrightness={optical ?? result?.brightness ?? 0}
      effectiveArduinoLActive={observation?.frame.arduinoLStates.get(componentId)}
      effectiveSevenSegmentBrightness={observation?.frame.sevenSegmentBrightness?.get(componentId)}
    />
  );
}

/** Ordinary electrical visuals share the committed result, never a proposed optical frame. */
function CommittedComponentVisual(props: ComponentProps<typeof OwnerVisual>) {
  const port = useContext(Context);
  const observation = useCommittedObservation(props.simulationRunning ? port : null);
  if (!port || !props.simulationRunning) return <OwnerVisual {...props} />;
  const result = committedResultProjection(observation?.result ?? null).resultByComponent.get(
    props.component.id,
  );
  let visualState = props.visualState;
  if (props.component.kind === 'lamp') visualState = result?.lit ? 'lit' : 'off';
  if (props.component.kind === 'rgb-led') {
    visualState =
      result?.presentationState === 'failed'
        ? 'burned'
        : result?.presentationState === 'destructive'
          ? result?.stressState === 'burned'
            ? 'burned'
            : 'overcurrent'
          : result?.lit
            ? 'lit'
            : 'off';
  }
  return (
    <OwnerVisual
      {...props}
      result={result}
      visualState={visualState}
      simulationTimeMs={(observation?.frame.atMicroseconds ?? 0) / 1000}
    />
  );
}
