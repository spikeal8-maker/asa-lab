import { withDiagnosticAnchors } from '../diagnostic-anchors.js';
import type { ElectronicsDocument, SchematicComponent } from '../document.js';
import type { SolveResult, DiagnosticCode } from '../solver.js';
import {
  isElectrolyticCapacitor,
  type ThermalTransientStateEntry,
} from './capacitor-transient-model.js';
import { thermalProfileFor } from './thermal-transient-model.js';
import {
  incandescentLampBrightnessPercent,
  incandescentLampFilamentState,
  incandescentLampResistanceOhm,
  INCANDESCENT_LAMP_PROFILE,
} from './incandescent-lamp-model.js';
export function applyThermalObservations(
  document: ElectronicsDocument,
  result: SolveResult,
  thermalById: ReadonlyMap<string, ThermalTransientStateEntry>,
  failedComponentIds: ReadonlySet<string>,
): SolveResult {
  const componentById = new Map(document.components.map((component) => [component.id, component]));
  const diagnostics = result.diagnostics.filter((diagnostic) => {
    if (diagnostic.code !== 'led_burnout') return true;
    return (diagnostic.componentIds ?? []).some(
      (id) => !thermalById.has(id) || failedComponentIds.has(id),
    );
  });
  for (const componentId of failedComponentIds) {
    const component = componentById.get(componentId);
    if (!component) continue;
    const code: DiagnosticCode =
      component.kind === 'led'
        ? 'led_burnout'
        : component.kind === 'lamp'
          ? 'lamp_burnout'
          : 'component_failed';
    if (
      diagnostics.some(
        (diagnostic) => diagnostic.code === code && diagnostic.componentIds?.includes(componentId),
      )
    ) {
      continue;
    }
    const fallbackLabel = isElectrolyticCapacitor(component)
      ? 'Конденсатор'
      : ((
          {
            source: 'Источник питания',
            resistor: 'Резистор',
            photoresistor: 'Фоторезистор',
            led: 'Светодиод',
            lamp: 'Лампа накаливания',
            diode: 'Диод',
            transistor: 'Транзистор',
          } as Partial<Record<SchematicComponent['kind'], string>>
        )[component.kind] ?? component.id);
    diagnostics.push({
      code,
      severity: 'error',
      message:
        component.kind === 'lamp'
          ? `${component.name ?? fallbackLabel}: нить перегорела, лампа разомкнула цепь.`
          : component.kind === 'source'
            ? `Перегрузка источника «${component.name ?? fallbackLabel}». Цепь разомкнута. Уменьшите нагрузку.`
            : `${component.name ?? fallbackLabel}: компонент вышел из строя.`,
      componentIds: [componentId],
      suggestedAction:
        component.kind === 'lamp'
          ? 'Остановите моделирование, уменьшите напряжение и запустите опыт заново.'
          : 'Остановите моделирование и исправьте причину перегрузки.',
    });
  }
  return {
    ...result,
    diagnostics: diagnostics.map(withDiagnosticAnchors),
    components: result.components.map((componentResult) => {
      const state = thermalById.get(componentResult.componentId);
      if (!state) return componentResult;
      const component = componentById.get(componentResult.componentId);
      const profile = component ? thermalProfileFor(component) : null;
      const temperatureCelsius = Math.round(state.temperatureCelsius * 10) / 10;
      const common = {
        temperatureCelsius,
        thermalLoadPercent: Math.round(state.loadRatio * 10_000) / 100,
        accumulatedDamagePercent: Math.min(100, Math.round(state.accumulatedDamage * 10_000) / 100),
      };
      if (state.failureMode === 'open') {
        return {
          ...componentResult,
          ...common,
          current: 0,
          power: 0,
          brightness: 0,
          lit: false,
          energized: false,
          terminalCurrents: Object.fromEntries(
            Object.keys(componentResult.terminalVoltages).map((terminal) => [terminal, 0]),
          ),
          ...(componentResult.branchCurrents
            ? {
                branchCurrents: Object.fromEntries(
                  Object.keys(componentResult.branchCurrents).map((branch) => [branch, 0]),
                ),
              }
            : {}),
          ...(componentResult.branchBrightness
            ? {
                branchBrightness: Object.fromEntries(
                  Object.keys(componentResult.branchBrightness).map((branch) => [branch, 0]),
                ),
              }
            : {}),
          stressState: 'burned',
          deviceHealth: 'failed_open',
          damageState: 'failed',
          presentationState: 'failed',
          ...(component?.kind === 'lamp'
            ? {
                effectiveResistanceOhm: incandescentLampResistanceOhm(temperatureCelsius),
                filamentState: 'burned' as const,
              }
            : {}),
        };
      }
      if (component?.kind === 'lamp') {
        const brightness = incandescentLampBrightnessPercent(temperatureCelsius);
        const filamentState = incandescentLampFilamentState(temperatureCelsius);
        const warning =
          state.loadRatio > INCANDESCENT_LAMP_PROFILE.warningVoltageRatio ||
          filamentState === 'overheated';
        const overheated = filamentState === 'overheated' || state.accumulatedDamage >= 0.35;
        return {
          ...componentResult,
          ...common,
          brightness: Math.round(brightness * 100) / 100,
          lit: brightness > 0.5,
          energized: Math.abs(componentResult.current) > 1e-6,
          effectiveResistanceOhm:
            Math.round(incandescentLampResistanceOhm(temperatureCelsius) * 1_000) / 1_000,
          filamentState,
          stressState: overheated ? 'overvoltage' : warning ? 'warning' : 'normal',
          deviceHealth: overheated ? 'overheated' : warning ? 'warning' : 'normal',
          damageState: overheated ? 'destructive_preview' : 'none',
          presentationState: overheated ? 'destructive' : warning ? 'warning' : 'normal',
        };
      }
      const warning =
        state.temperatureCelsius >= (profile?.warningTemperatureCelsius ?? 80) ||
        componentResult.stressState === 'overcurrent' ||
        componentResult.stressState === 'burned';
      const overheated =
        state.temperatureCelsius >= (profile?.overheatTemperatureCelsius ?? 120) ||
        state.accumulatedDamage >= 0.35;
      return {
        ...componentResult,
        ...common,
        deviceHealth: overheated ? 'overheated' : warning ? 'warning' : 'normal',
        damageState: 'none',
        presentationState: overheated ? 'destructive' : warning ? 'warning' : 'normal',
      };
    }),
  };
}
