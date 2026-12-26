import {
  useLayoutEffect,
  useRef,
  type Dispatch,
  type PointerEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { ActuatorPress } from './workbench-model';
import type { RuntimeComponentOverrides } from './workbench-runtime-controls';

export function useWorkbenchButtonPresses(
  projectId: string,
  simulationRunning: boolean,
  stageRef: RefObject<SVGSVGElement | null>,
  setRuntimeOverrides: Dispatch<SetStateAction<RuntimeComponentOverrides>>,
  setComponentState: (id: string, state: boolean, message?: string) => void,
) {
  const actuatorPressRef = useRef(new Map<number, ActuatorPress>());
  useLayoutEffect(() => {
    const buttons = actuatorPressRef.current;
    const stage = stageRef.current;
    return () => {
      for (const id of buttons.keys())
        if (stage?.hasPointerCapture(id)) stage.releasePointerCapture(id);
      // A suspended editor can lose capture while the simulation survives.
      const held = new Set([...buttons.values()].map((press) => press.componentId));
      buttons.clear();
      if (held.size)
        setRuntimeOverrides((current) => {
          const next = { ...current };
          for (const id of held)
            if (current[id]?.state) next[id] = { ...current[id], state: false };
          return next;
        });
    };
  }, [projectId, simulationRunning, stageRef, setRuntimeOverrides]);

  function releaseButton(pointerId: number): boolean {
    const buttons = actuatorPressRef.current;
    const press = buttons.get(pointerId);
    if (!press) return false;
    buttons.delete(pointerId);
    // Two contacts on the same cap still close only one physical switch.
    if (![...buttons.values()].some((p) => p.componentId === press.componentId))
      setComponentState(press.componentId, false, 'Кнопка отпущена.');
    return true;
  }

  function pressButton(pointerId: number, componentId: string): void {
    actuatorPressRef.current.set(pointerId, { componentId, pointerId, kind: 'button' });
    stageRef.current?.setPointerCapture(pointerId);
    setComponentState(componentId, true, 'Кнопка нажата.');
  }

  function finishButtonPointer(event: PointerEvent<SVGSVGElement>): boolean {
    if (!releaseButton(event.pointerId)) return false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    return true;
  }

  return { actuatorPressRef, releaseButton, finishButtonPointer, pressButton };
}
