import { captureDeviceModelDefinition } from './device-model.js';
import type { SchematicComponent, Terminal } from '../document.js';
import type {
  IterativeDcDeviceModel,
  IterativeDcStampContext,
  ModelIssue,
  NormalizedDevice,
} from './device-model.js';

export const L298N_TYPE = 'l298n-motor-driver';
export const L298N_TERMINALS = [
  '+12V',
  'GND',
  '+5V',
  'OUT1',
  'OUT2',
  'OUT3',
  'OUT4',
  'IN1',
  'IN2',
  'IN3',
  'IN4',
] as const;
export type L298nBridgeMode =
  'coast' | 'forward' | 'reverse' | 'brake-low' | 'brake-high' | 'unknown';
export type L298nLogic = 'low' | 'high' | 'unknown';
export interface L298nParameters {
  readonly enaJumperInstalled: boolean;
  readonly enbJumperInstalled: boolean;
  readonly regulatorJumperInstalled: boolean;
  readonly outputOnResistanceOhm: number;
  readonly logicLoadResistanceOhm: number;
  readonly inputPullDowns: boolean;
  readonly lowDropoutRegulator: boolean;
}
export interface L298nChannelState {
  readonly mode: L298nBridgeMode;
  readonly firstRail: '+12V' | 'GND' | null;
  readonly secondRail: '+12V' | 'GND' | null;
}
export interface L298nIterationState {
  readonly channelA: L298nChannelState;
  readonly channelB: L298nChannelState;
  readonly logicPowered: boolean;
  readonly motorPowered: boolean;
  readonly inputKnown: boolean;
  readonly regulatorMode: 'off' | 'dropout' | 'regulated';
  /** Failed start for this DC operating point only, never persisted across steps. */
  readonly supplyCollapsed: boolean;
  readonly regulatorConflict: boolean;
  readonly voltageOutOfRange: boolean;
  /** Active external flyback diodes; immutable within one MNA iteration. */
  readonly flybackMask: number;
}
export interface L298nOperatingPoint {
  readonly terminalVoltages: Readonly<Record<Terminal, number>>;
  readonly drivenTerminals: ReadonlySet<string>;
  /** Pins sharing a physical net with another terminal. Omission keeps all limits in force. */
  readonly connectedTerminals?: ReadonlySet<Terminal>;
  readonly externalLogicSourcePresent?: boolean;
  /** Same-instant sampling must not silently retry a failed loaded start. */
  readonly heldStartInputs?: string;
}
export interface L298nObservation {
  readonly componentId: string;
  readonly channelA: L298nBridgeMode;
  readonly channelB: L298nBridgeMode;
  readonly logicPowered: boolean;
  readonly motorPowered: boolean;
  readonly ledOn: boolean;
  readonly terminalCurrents: Readonly<Record<string, number>>;
  readonly supplyCurrentAmp: number;
  readonly powerWatt: number;
  readonly overCurrent: boolean;
  readonly unsupported: boolean;
}
const COAST: L298nChannelState = Object.freeze({
  mode: 'coast',
  firstRail: null,
  secondRail: null,
});
const UNKNOWN: L298nChannelState = Object.freeze({
  mode: 'unknown',
  firstRail: null,
  secondRail: null,
});
const INITIAL: L298nIterationState = Object.freeze({
  channelA: COAST,
  channelB: COAST,
  logicPowered: false,
  motorPowered: false,
  inputKnown: true,
  regulatorMode: 'off',
  supplyCollapsed: false,
  regulatorConflict: false,
  voltageOutOfRange: false,
  flybackMask: 0,
});
/**
 * Generic-board educational diode assumptions, not an identified owner part.
 * ST L298 DS0218 Rev 5, Figure 8/9, requires external fast flyback diodes for
 * inductive/PWM loads. A piecewise-linear Vf + I*R branch remains in the SAME
 * MNA matrix and observation ledger; it neither resets winding current nor
 * supplies energy. At Vf the existing active set is retained.
 */
export const L298N_FLYBACK_PROFILE = Object.freeze({
  forwardVoltageVolt: 0.7,
  dynamicResistanceOhm: 0.1,
});
// Bounds the branch-current error at the knee to 10 pA for the 0.1 Ω stamp.
const FLYBACK_KNEE_ROUNDOFF_VOLT = 1e-12;
/**
 * Bounded 43 mm module profile, not the IC's absolute maximum rating.
 * TTL thresholds follow ST DS0218 Rev 5 table 4. Output resistance, logic
 * load and diode values are explicit educational approximations.
 */
export const L298N_INPUT_PROFILE = Object.freeze({
  minimumVoltageVolt: -0.3,
  lowMaximumVoltageVolt: 1.5,
  highMinimumVoltageVolt: 2.3,
  maximumVoltageVolt: 5.5,
});
export const L298N_BOARD_PROFILE = Object.freeze({
  profileId: 'l298n-red-43mm-v1',
  version: 1,
  outputOnResistanceOhm: 1.2,
  // Equivalent enabled logic load at 5 V (ST L298 DS0218 table 4,
  // ISS typical, Ven high, inputs low). No hidden supply at the logic pin.
  logicLoadResistanceOhm: 5 / 0.024,
  maxChannelCurrentAmp: 2,
  minimumSupplyVoltageVolt: -0.3,
  logicOperatingMinimumVolt: 4.5,
  logicMaximumVolt: 5.5,
  motorOperatingMinimumVolt: 4.5,
  motorMaximumVolt: 35,
  input: L298N_INPUT_PROFILE,
  flyback: L298N_FLYBACK_PROFILE,
  // Educational low-drop board option, independent of battery type or wiring.
  // ST LDO40L, DS12711 rev. 3 p.6: 36 mV at 100 mA, 140 mV at 400 mA
  // (5 V output, typical). Approximate the pass FET by 0.36 ohm. The same
  // current leaves VS and enters logic, including in dropout.
  lowDropout: Object.freeze({
    dropoutKneeVolt: 0,
    dropoutConductanceSiemens: 1 / 0.36,
    minimumInputVolt: 5.15,
    maxCurrentAmp: 0.4,
  }),
  regulator: Object.freeze({
    // Guaranteed regulation range. Keep the external-source/backfeed
    // checks conservative outside it, even if this light load can start.
    minimumInputVolt: 7,
    // ST L78M DS0425 Rev 24, Fig. 9, typical at 25 °C. Fit the loaded
    // curves at VS=6 V: VO ≈ 4.4 V at 40 mA and ≈ 4.0 V at 100 mA.
    // VS - VO ≈ 1.333 V + I * 6.667 Ω. This is a local approximation
    // near the low-headroom knee, not a guaranteed value for every module.
    dropoutKneeVolt: 4 / 3,
    dropoutConductanceSiemens: 0.15,
    maximumInputVolt: 12,
    // Switching comparisons only; MNA stamps and energy use unrounded voltages.
    inputVoltageDecimalPlaces: 12,
    outputVolt: 5,
    gainSiemens: 10,
    maxCurrentAmp: 0.5,
    reverseCurrentToleranceAmp: 0.001,
  }),
});
// Optional resistor pack on the educational module, not a property of the
// bare L298 IC. ENA/ENB retain their own jumper and external-drive semantics.
const DIRECTION_INPUTS: readonly string[] = ['IN1', 'IN2', 'IN3', 'IN4'];
const INPUT_PULL_DOWN_OHM = 10_000;

function inputReferenced(config: L298nParameters, point: L298nOperatingPoint, pin: string) {
  return (
    point.drivenTerminals.has(pin) || (config.inputPullDowns && DIRECTION_INPUTS.includes(pin))
  );
}

const OUTPUT_ON_RESISTANCE_OHM = L298N_BOARD_PROFILE.outputOnResistanceOhm;
const LOGIC_LOAD_RESISTANCE_OHM = L298N_BOARD_PROFILE.logicLoadResistanceOhm;
const MAX_CHANNEL_CURRENT_AMP = L298N_BOARD_PROFILE.maxChannelCurrentAmp;
const REGULATOR_GAIN_SIEMENS = L298N_BOARD_PROFILE.regulator.gainSiemens;

export function l298nPassElement(config: Pick<L298nParameters, 'lowDropoutRegulator'>) {
  return config.lowDropoutRegulator
    ? L298N_BOARD_PROFILE.lowDropout
    : L298N_BOARD_PROFILE.regulator;
}

function l298nRegulatorCurrent(
  config: L298nParameters,
  mode: L298nIterationState['regulatorMode'],
  supplyVoltage: number,
  logicVoltage: number,
): number {
  if (mode === 'off') return 0;
  const { dropoutKneeVolt, dropoutConductanceSiemens } = l298nPassElement(config);
  if (mode === 'dropout')
    return dropoutConductanceSiemens * (supplyVoltage - logicVoltage - dropoutKneeVolt);
  return REGULATOR_GAIN_SIEMENS * (L298N_BOARD_PROFILE.regulator.outputVolt - logicVoltage);
}

function regulatorMode(
  config: L298nParameters,
  enabled: boolean,
  supplyVoltage: number,
  logicVoltage: number,
): L298nIterationState['regulatorMode'] {
  const { minimumInputVolt, dropoutKneeVolt } = l298nPassElement(config);
  const { maximumInputVolt } = L298N_BOARD_PROFILE.regulator;
  const input = l298nRegulatorInputVoltage(supplyVoltage);
  if (
    !enabled ||
    !Number.isFinite(input) ||
    // The series pass element can still carry current into an unpowered
    // logic rail. Opening it at the bridge's 4.5 V threshold would make a
    // current-limited source alternate between open circuit and overload.
    input <= dropoutKneeVolt ||
    input > maximumInputVolt
  )
    return 'off';
  if (input >= minimumInputVolt) return 'regulated';
  // Pick the limiting branch using the current operating point. Re-solve
  // whenever this changes. Both branches take their entire current from VS.
  const available = l298nRegulatorCurrent(config, 'dropout', supplyVoltage, logicVoltage);
  const demand = l298nRegulatorCurrent(config, 'regulated', supplyVoltage, logicVoltage);
  return available < demand - 1e-12 ? 'dropout' : 'regulated';
}

function regulatorOverCurrent(config: L298nParameters, current: number): boolean {
  return (
    current < -L298N_BOARD_PROFILE.regulator.reverseCurrentToleranceAmp ||
    current > l298nPassElement(config).maxCurrentAmp
  );
}

const FLYBACK_EDGES = [
  ['OUT1', '+12V', 'A'],
  ['OUT2', '+12V', 'A'],
  ['OUT3', '+12V', 'B'],
  ['OUT4', '+12V', 'B'],
  ['GND', 'OUT1', 'A'],
  ['GND', 'OUT2', 'A'],
  ['GND', 'OUT3', 'B'],
  ['GND', 'OUT4', 'B'],
] as const;

function sameBridgeRails(previous: L298nChannelState, next: L298nChannelState): boolean {
  return previous.firstRail === next.firstRail && previous.secondRail === next.secondRail;
}

export function isL298n(component: SchematicComponent): boolean {
  return component.componentTypeId === L298N_TYPE;
}
export function l298nConfiguration(component: SchematicComponent) {
  const props = component.stateProperties ?? {};
  // Saved catalog modules predate these two selectable options. Resolve them
  // the same way as the editor, even if a server solves the document directly.
  // Bare model instances without the catalog variant retain their original
  // 78M05 and floating inputs. Explicit settings always take priority.
  const catalogBoard = component.variantId === L298N_TYPE;
  return {
    enaJumperInstalled: props['enaJumperInstalled'] !== false,
    enbJumperInstalled: props['enbJumperInstalled'] !== false,
    regulatorJumperInstalled: props['regulatorJumperInstalled'] !== false,
    inputPullDowns: (props['inputPullDowns'] ?? catalogBoard) === true,
    lowDropoutRegulator: (props['lowDropoutRegulator'] ?? catalogBoard) === true,
  };
}
/** Prevent matrix roundoff from toggling the pass element at exactly 7 or 12 V. */
export function l298nRegulatorInputVoltage(value: number): number {
  return Number.isFinite(value)
    ? Number(value.toFixed(L298N_BOARD_PROFILE.regulator.inputVoltageDecimalPlaces))
    : value;
}
export function l298nLogicLevel(value: number, reference: number, driven: boolean): L298nLogic {
  if (!driven || !Number.isFinite(value) || !Number.isFinite(reference)) return 'unknown';
  const relative = value - reference;
  if (
    relative >= L298N_INPUT_PROFILE.minimumVoltageVolt &&
    relative <= L298N_INPUT_PROFILE.lowMaximumVoltageVolt
  )
    return 'low';
  if (
    relative >= L298N_INPUT_PROFILE.highMinimumVoltageVolt &&
    relative <= L298N_INPUT_PROFILE.maximumVoltageVolt
  )
    return 'high';
  return 'unknown';
}
export function l298nControlLevels(voltages: Readonly<Partial<Record<Terminal, number>>>): string {
  return ['ENA', 'ENB', ...DIRECTION_INPUTS]
    .map((pin) => {
      const level = l298nLogicLevel(voltages[pin] ?? NaN, voltages.GND ?? NaN, true);
      return level === 'high' ? '1' : level === 'low' ? '0' : '?';
    })
    .join('');
}
function channelState(
  enable: L298nLogic,
  first: L298nLogic,
  second: L298nLogic,
): L298nChannelState {
  if (enable === 'unknown') return UNKNOWN;
  if (enable === 'low') return COAST;
  if (first === 'unknown' || second === 'unknown') return UNKNOWN;
  if (first === 'high' && second === 'low')
    return { mode: 'forward', firstRail: '+12V', secondRail: 'GND' };
  if (first === 'low' && second === 'high')
    return { mode: 'reverse', firstRail: 'GND', secondRail: '+12V' };
  return first === 'low'
    ? { mode: 'brake-low', firstRail: 'GND', secondRail: 'GND' }
    : { mode: 'brake-high', firstRail: '+12V', secondRail: '+12V' };
}

export function l298nUnresolvedInputs(
  config: L298nParameters,
  channelA: L298nChannelState,
  channelB: L298nChannelState,
  point: L298nOperatingPoint,
): Terminal[] {
  const outputs = point.connectedTerminals;
  const pins: Terminal[] = [];
  if (channelA.mode === 'unknown' && (!outputs || outputs.has('OUT1') || outputs.has('OUT2'))) {
    if (!config.enaJumperInstalled) pins.push('ENA');
    pins.push('IN1', 'IN2');
  }
  if (channelB.mode === 'unknown' && (!outputs || outputs.has('OUT3') || outputs.has('OUT4'))) {
    if (!config.enbJumperInstalled) pins.push('ENB');
    pins.push('IN3', 'IN4');
  }
  return pins.filter(
    (pin) =>
      l298nLogicLevel(
        point.terminalVoltages[pin],
        point.terminalVoltages['GND'],
        inputReferenced(config, point, pin),
      ) === 'unknown',
  );
}

export function l298nFailureMessage(
  config: L298nParameters,
  state: L298nIterationState,
  point: L298nOperatingPoint,
  issue: L298nObservation,
  motorAndLogicJoined: boolean,
): string {
  if (motorAndLogicJoined && (state.regulatorConflict || state.voltageOutOfRange))
    return 'L298N: клеммы +12V и +5V соединены. Уберите перемычку между силовым и логическим питанием.';
  if (state.regulatorConflict)
    return 'L298N: внешнее питание +5V подключено при установленной 5V_EN. Снимите 5V_EN или отключите внешний источник +5V.';
  if (state.voltageOutOfRange) {
    const voltage = (pin: string) => point.terminalVoltages[pin] - point.terminalVoltages['GND'];
    if (
      voltage('+12V') < L298N_BOARD_PROFILE.minimumSupplyVoltageVolt ||
      voltage('+12V') > L298N_BOARD_PROFILE.motorMaximumVolt
    )
      return 'L298N: напряжение силового питания вне допустимого диапазона. Проверьте напряжение и полярность батареи на +12V и GND.';
    if (
      config.regulatorJumperInstalled &&
      voltage('+12V') > L298N_BOARD_PROFILE.regulator.maximumInputVolt
    )
      return 'L298N: на +12V больше 12 В. Снимите 5V_EN и подайте отдельные 5 В относительно GND.';
    if (
      voltage('+5V') < L298N_BOARD_PROFILE.minimumSupplyVoltageVolt ||
      voltage('+5V') > L298N_BOARD_PROFILE.logicMaximumVolt
    )
      return 'L298N: напряжение на +5V вне допустимого диапазона. Проверьте полярность и питание логики относительно GND.';
    return 'L298N: напряжение управляющего входа вне допустимого диапазона. Проверьте уровень IN/EN относительно GND и общий минус источников.';
  }
  if (issue.overCurrent) {
    if (
      regulatorOverCurrent(
        config,
        l298nRegulatorCurrent(
          config,
          state.regulatorMode,
          point.terminalVoltages['+12V'] - point.terminalVoltages['GND'],
          point.terminalVoltages['+5V'] - point.terminalVoltages['GND'],
        ),
      )
    )
      return 'L298N: недопустимый ток стабилизатора +5V. Проверьте нагрузку на +5V и подключение внешнего питания.';
    return 'L298N: ток силового канала превышает 2 А. Проверьте нагрузку и соединения выходов.';
  }
  const pins = l298nUnresolvedInputs(config, state.channelA, state.channelB, point);
  const names = pins.join(', ');
  if (pins.some((pin) => pin === 'ENA' || pin === 'ENB'))
    return `L298N: нет сигнала на ${names}. Установите перемычку нужного канала или подключите его EN к управляющему выходу с общим GND.`;
  if (!config.inputPullDowns && pins.every((pin) => !point.drivenTerminals.has(pin)))
    return `L298N: входы ${names} без сигнала. Для кнопок включите подтяжку к GND в свойствах драйвера. Для Arduino соедините GND обеих плат.`;
  return `L298N: на ${names} промежуточный уровень. Проверьте общий GND и напряжение входов. Для 0 нужно не более 1,5 В, для 1 — от 2,3 В.`;
}

/**
 * Restricted iterative DeviceModel for the EXISTING ASA Lab MNA matrix.
 * Resistive output stages are stamped onto the canonical nets and loaded by
 * the real motor model. Control inputs come from actual net voltages at this
 * physical-time step, including Arduino PWM transitions.
 *
 * With 5V_EN fitted the selected 78M05 or LDO can conduct in dropout.
 * Logic still needs at least 4.5 V. It draws actual supply
 * current from VS; simultaneous external +5 V supply is fail-closed.
 * External 4.5–5.5 V logic supply is used when the shunt is removed.
 */
export const L298N_DC_MODEL: IterativeDcDeviceModel<
  L298nParameters,
  L298nIterationState,
  L298nOperatingPoint,
  L298nObservation
> = {
  id: 'l298n-dual-hbridge',
  version: 1,
  analyses: ['dc'],
  validate(component): readonly ModelIssue[] {
    const issues: ModelIssue[] = [];
    if (!isL298n(component)) {
      return [{ code: 'l298n_wrong_component', message: 'Ожидается L298N.' }];
    }
    const pins = new Set(component.pinIds ?? []);
    for (const id of L298N_TERMINALS) {
      if (!pins.has(id))
        issues.push({ code: 'l298n_missing_pin', message: 'Нет контакта ' + id + '.' });
    }
    const state = component.stateProperties ?? {};
    for (const key of [
      'enaJumperInstalled',
      'enbJumperInstalled',
      'regulatorJumperInstalled',
      'inputPullDowns',
      'lowDropoutRegulator',
    ]) {
      if (state[key] !== undefined && typeof state[key] !== 'boolean') {
        issues.push({
          code: 'l298n_invalid_jumper',
          message: 'Неверная конфигурация ' + key + '.',
        });
      }
    }
    const config = l298nConfiguration(component);
    if (!config.enaJumperInstalled && !pins.has('ENA')) {
      issues.push({
        code: 'l298n_ena_missing',
        message: 'При снятом шунте ENA требуется вход ENA.',
      });
    }
    if (!config.enbJumperInstalled && !pins.has('ENB')) {
      issues.push({
        code: 'l298n_enb_missing',
        message: 'При снятом шунте ENB требуется вход ENB.',
      });
    }
    return issues;
  },
  normalize(component): NormalizedDevice<L298nParameters> {
    return {
      componentId: component.id,
      component,
      parameters: {
        ...l298nConfiguration(component),
        outputOnResistanceOhm: OUTPUT_ON_RESISTANCE_OHM,
        logicLoadResistanceOhm: LOGIC_LOAD_RESISTANCE_OHM,
      },
    };
  },
  initialIterationState(): L298nIterationState {
    return INITIAL;
  },
  stampDc(context: IterativeDcStampContext, instance: NormalizedDevice<L298nParameters>, state) {
    const component = instance.component;
    context.stampConductance(
      context.node(component, '+5V'),
      context.node(component, 'GND'),
      1 / instance.parameters.logicLoadResistanceOhm,
    );
    if (instance.parameters.inputPullDowns) {
      const ground = context.node(component, 'GND');
      for (const pin of DIRECTION_INPUTS)
        context.stampConductance(context.node(component, pin), ground, 1 / INPUT_PULL_DOWN_OHM);
    }
    if (state.regulatorMode === 'dropout') {
      const { dropoutKneeVolt, dropoutConductanceSiemens } = l298nPassElement(instance.parameters);
      const vs = context.node(component, '+12V');
      const logic = context.node(component, '+5V');
      context.stampConductance(vs, logic, dropoutConductanceSiemens);
      context.stampOffset(vs, logic, dropoutKneeVolt * dropoutConductanceSiemens);
    } else if (state.regulatorMode === 'regulated') {
      // The internal linear pass element transfers KCL current from VS to the
      // +5V rail. A high-gain VCCS with 5 V setpoint is NOT a free source:
      // the same current is drawn from VS at each physical-time solve.
      const logic = context.node(component, '+5V');
      const motorSupply = context.node(component, '+12V');
      const ground = context.node(component, 'GND');
      context.stampVccs(logic, motorSupply, logic, ground, REGULATOR_GAIN_SIEMENS);
      context.stampOffset(
        logic,
        motorSupply,
        REGULATOR_GAIN_SIEMENS * L298N_BOARD_PROFILE.regulator.outputVolt,
      );
    }
    // External protection is passive: EN/logic power cannot disconnect it.
    for (const [index, [anode, cathode]] of FLYBACK_EDGES.entries()) {
      if ((state.flybackMask & (1 << index)) === 0) continue;
      const a = context.node(component, anode);
      const c = context.node(component, cathode);
      const conductance = 1 / L298N_FLYBACK_PROFILE.dynamicResistanceOhm;
      context.stampConductance(a, c, conductance);
      context.stampOffset(a, c, conductance * L298N_FLYBACK_PROFILE.forwardVoltageVolt);
    }
    if (!state.motorPowered || !state.logicPowered) return;
    for (const [terminal, rail] of [
      ['OUT1', state.channelA.firstRail],
      ['OUT2', state.channelA.secondRail],
      ['OUT3', state.channelB.firstRail],
      ['OUT4', state.channelB.secondRail],
    ] as const) {
      if (rail === null) continue;
      context.stampConductance(
        context.node(component, terminal),
        context.node(component, rail),
        1 / instance.parameters.outputOnResistanceOhm,
      );
    }
  },
  evaluateIteration(instance, state, point) {
    const v = (terminal: string) => point.terminalVoltages[terminal] ?? Number.NaN;
    const ground = v('GND');
    const logicVolt = v('+5V') - ground;
    const motorVolt = v('+12V') - ground;
    const regulatorInputVolt = l298nRegulatorInputVoltage(motorVolt);
    // A weak pack can recover as soon as the bridge disconnects. Repeatedly
    // reconnecting it in the same DC solve would oscillate between two invalid
    // operating points. Report the failed start with both outputs coasting.
    // Retry from the actual source on the next time step, never inject power.
    const supplyCollapsed =
      state.supplyCollapsed ||
      (state.logicPowered &&
        state.motorPowered &&
        point.heldStartInputs !== undefined &&
        point.heldStartInputs === l298nControlLevels(point.terminalVoltages)) ||
      (state.regulatorMode !== 'off' &&
        state.logicPowered &&
        (state.channelA.firstRail !== null || state.channelB.firstRail !== null) &&
        (motorVolt < L298N_BOARD_PROFILE.motorOperatingMinimumVolt ||
          (state.regulatorMode === 'dropout' &&
            logicVolt < L298N_BOARD_PROFILE.logicOperatingMinimumVolt)));
    const logicPowered =
      !supplyCollapsed &&
      logicVolt >= L298N_BOARD_PROFILE.logicOperatingMinimumVolt &&
      logicVolt <= L298N_BOARD_PROFILE.logicMaximumVolt;
    const motorPowered =
      motorVolt >= L298N_BOARD_PROFILE.motorOperatingMinimumVolt &&
      motorVolt <= L298N_BOARD_PROFILE.motorMaximumVolt;
    const regulatorConflict =
      instance.parameters.regulatorJumperInstalled && point.externalLogicSourcePresent === true;
    const enabled = instance.parameters.regulatorJumperInstalled && !regulatorConflict;
    // A CV → CC transition can drive the *trial* VS negative while the
    // previous 5 V stamp demands more current than the source can supply.
    // Re-solve with the finite pass resistance before deciding it is open.
    // An actual reversed supply still fails the voltage limits below.
    const mode =
      enabled &&
      state.regulatorMode === 'regulated' &&
      Number.isFinite(motorVolt) &&
      motorVolt <= l298nPassElement(instance.parameters).dropoutKneeVolt
        ? 'dropout'
        : regulatorMode(instance.parameters, enabled, motorVolt, logicVolt);
    const config = instance.parameters;
    const input = (terminal: string) =>
      l298nLogicLevel(v(terminal), ground, inputReferenced(config, point, terminal));
    const ena: L298nLogic = config.enaJumperInstalled ? 'high' : input('ENA');
    const enb: L298nLogic = config.enbJumperInstalled ? 'high' : input('ENB');
    const channelA =
      logicPowered && motorPowered ? channelState(ena, input('IN1'), input('IN2')) : COAST;
    const channelB =
      logicPowered && motorPowered ? channelState(enb, input('IN3'), input('IN4')) : COAST;
    const controls = [
      'IN1',
      'IN2',
      'IN3',
      'IN4',
      ...(config.enaJumperInstalled ? [] : ['ENA']),
      ...(config.enbJumperInstalled ? [] : ['ENB']),
    ];
    const voltageOutOfRange =
      !Number.isFinite(logicVolt) ||
      !Number.isFinite(motorVolt) ||
      logicVolt < L298N_BOARD_PROFILE.minimumSupplyVoltageVolt ||
      logicVolt > L298N_BOARD_PROFILE.logicMaximumVolt ||
      motorVolt < L298N_BOARD_PROFILE.minimumSupplyVoltageVolt ||
      motorVolt > L298N_BOARD_PROFILE.motorMaximumVolt ||
      (config.regulatorJumperInstalled &&
        regulatorInputVolt > L298N_BOARD_PROFILE.regulator.maximumInputVolt) ||
      controls.some((pin) => {
        const voltage = v(pin) - ground;
        if (!Number.isFinite(voltage)) return true;
        // An open pin has only the numerical shunt to the solver reference.
        // Connected pins still need rating checks even if no driver was recognized.
        if (point.connectedTerminals && !point.connectedTerminals.has(pin)) return false;
        return (
          voltage < L298N_INPUT_PROFILE.minimumVoltageVolt ||
          voltage > L298N_INPUT_PROFILE.maximumVoltageVolt
        );
      });
    // A change of bridge arms invalidates voltages measured with the old stamp.
    // Evaluate that channel's diodes on the next matrix, including during coast.
    const matchingRails = {
      A: sameBridgeRails(state.channelA, channelA),
      B: sameBridgeRails(state.channelB, channelB),
    };
    const flybackMask = FLYBACK_EDGES.reduce((mask, [anode, cathode, channel], index) => {
      if (!matchingRails[channel]) return mask;
      // Without a winding or a conducting bridge an isolated output has no
      // return path. Its numerical reference is not a source of flyback current.
      const bridge = channel === 'A' ? channelA : channelB;
      const output = anode === 'GND' ? cathode : anode;
      if (
        bridge.firstRail === null &&
        point.connectedTerminals &&
        !point.connectedTerminals.has(output)
      )
        return mask;
      const anodeVolt = v(anode);
      const cathodeVolt = v(cathode);
      const overdrive = anodeVolt - cathodeVolt - L298N_FLYBACK_PROFILE.forwardVoltageVolt;
      if (!Number.isFinite(overdrive)) return mask;
      const bit = 1 << index;
      // An active clamp can set a floating winding's common-mode voltage at Vf
      // without current. Removing its stamp at that tie can make it turn on again.
      // Allow roundoff in the voltage comparison only. The stamp and ledger agree.
      const keepActive =
        (state.flybackMask & bit) !== 0 && overdrive >= -FLYBACK_KNEE_ROUNDOFF_VOLT;
      return overdrive > 0 || keepActive ? mask | bit : mask;
    }, 0);
    const next: L298nIterationState = {
      channelA,
      channelB,
      logicPowered,
      motorPowered,
      inputKnown:
        (channelA.mode !== 'unknown' && channelB.mode !== 'unknown') ||
        l298nUnresolvedInputs(config, channelA, channelB, point).length === 0,
      regulatorMode: mode,
      supplyCollapsed,
      regulatorConflict,
      voltageOutOfRange,
      flybackMask,
    };
    return {
      state: next,
      changed:
        next.channelA.mode !== state.channelA.mode ||
        next.channelB.mode !== state.channelB.mode ||
        next.logicPowered !== state.logicPowered ||
        next.motorPowered !== state.motorPowered ||
        next.inputKnown !== state.inputKnown ||
        next.regulatorMode !== state.regulatorMode ||
        next.supplyCollapsed !== state.supplyCollapsed ||
        next.regulatorConflict !== state.regulatorConflict ||
        next.voltageOutOfRange !== state.voltageOutOfRange ||
        next.flybackMask !== state.flybackMask,
    };
  },
  observe(instance, state, point) {
    const v = (terminal: string) => point.terminalVoltages[terminal] ?? 0;
    const currents: Record<string, number> = Object.fromEntries(
      [...L298N_TERMINALS, 'ENA', 'ENB'].map((terminal) => [terminal, 0]),
    );
    const iLogic = (v('+5V') - v('GND')) / instance.parameters.logicLoadResistanceOhm;
    currents['+5V'] += iLogic;
    currents['GND'] -= iLogic;
    let powerWatt = iLogic * (v('+5V') - v('GND'));
    if (instance.parameters.inputPullDowns) {
      for (const pin of DIRECTION_INPUTS) {
        const voltage = v(pin) - v('GND');
        const current = voltage / INPUT_PULL_DOWN_OHM;
        currents[pin] += current;
        currents['GND'] -= current;
        powerWatt += voltage * current;
      }
    }
    const regulatorCurrent = l298nRegulatorCurrent(
      instance.parameters,
      state.regulatorMode,
      v('+12V') - v('GND'),
      v('+5V') - v('GND'),
    );
    currents['+12V'] += regulatorCurrent;
    currents['+5V'] -= regulatorCurrent;
    powerWatt += regulatorCurrent * (v('+12V') - v('+5V'));
    let overCurrent = regulatorOverCurrent(instance.parameters, regulatorCurrent);
    const edges = [
      ['OUT1', state.channelA.firstRail],
      ['OUT2', state.channelA.secondRail],
      ['OUT3', state.channelB.firstRail],
      ['OUT4', state.channelB.secondRail],
    ] as const;
    for (const [terminal, rail] of edges) {
      if (rail === null) continue;
      const current = (v(terminal) - v(rail)) / instance.parameters.outputOnResistanceOhm;
      currents[terminal] += current;
      currents[rail] -= current;
      powerWatt += current * current * instance.parameters.outputOnResistanceOhm;
      if (Math.abs(current) > MAX_CHANNEL_CURRENT_AMP) overCurrent = true;
    }
    for (const [index, [anode, cathode]] of FLYBACK_EDGES.entries()) {
      if ((state.flybackMask & (1 << index)) === 0) continue;
      const dropVolt = v(anode) - v(cathode);
      const current =
        (dropVolt - L298N_FLYBACK_PROFILE.forwardVoltageVolt) /
        L298N_FLYBACK_PROFILE.dynamicResistanceOhm;
      // No clipping: the accepted active set must agree with the stamped branch.
      currents[anode] += current;
      currents[cathode] -= current;
      powerWatt += current * dropVolt;
      if (Math.abs(current) > MAX_CHANNEL_CURRENT_AMP) overCurrent = true;
    }
    // A regenerative output can share current between a stage and a diode.
    // The module's channel limit applies to their summed terminal current too.
    for (const terminal of ['OUT1', 'OUT2', 'OUT3', 'OUT4'])
      if (Math.abs(currents[terminal]!) > MAX_CHANNEL_CURRENT_AMP) overCurrent = true;
    return {
      componentId: instance.componentId,
      channelA: state.channelA.mode,
      channelB: state.channelB.mode,
      logicPowered: state.logicPowered,
      motorPowered: state.motorPowered,
      ledOn: state.logicPowered,
      terminalCurrents: currents,
      supplyCurrentAmp: currents['+12V'],
      powerWatt,
      overCurrent,
      unsupported:
        !state.inputKnown || overCurrent || state.regulatorConflict || state.voltageOutOfRange,
    };
  },
};

export const motorDriverIsOriginal = captureDeviceModelDefinition([
  L298N_DC_MODEL,
  L298N_TERMINALS,
]);
