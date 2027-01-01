import type { SchematicComponent } from '../api';
import type { WorkbenchComponentBodyController } from './committed-result-presentation';

export interface BodyProps {
  controller: WorkbenchComponentBodyController;
  controllerRef?: { readonly current: WorkbenchComponentBodyController };
  maskRevision?: number;
  component: SchematicComponent;
  onSupplySwitchAvailability?: ((id: string, available: boolean) => void) | undefined;
}

// During a live sweep the editor changes, but these bodies either have no
// moving controls or subscribe directly to their own optical observation.
// Mounted leads also depend on a different component's position.
export function sameLiveBody(before: BodyProps, after: BodyProps) {
  const { component, controller, controllerRef } = after;
  const previous = before.controller;
  if (
    !controllerRef ||
    controllerRef !== before.controllerRef ||
    !controller.simulationRunning ||
    !previous.simulationRunning ||
    !controller.nativeOpticalPresentation ||
    controller.nativeOpticalPresentation !== previous.nativeOpticalPresentation ||
    component !== before.component ||
    controller.selection !== previous.selection ||
    controller.viewport.zoom !== previous.viewport.zoom ||
    after.onSupplySwitchAvailability !== before.onSupplySwitchAvailability ||
    after.maskRevision !== before.maskRevision ||
    Object.keys(component.holeBindings ?? {}).length
  )
    return false;
  return (
    component.kind === 'breadboard' ||
    component.componentTypeId === 'resistor-axial' ||
    component.componentTypeId === 'transistor-npn' ||
    component.componentTypeId === 'seven-segment-display' ||
    component.componentTypeId === 'arduino-uno'
  );
}
