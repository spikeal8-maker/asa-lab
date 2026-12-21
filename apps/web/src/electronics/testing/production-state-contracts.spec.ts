import { describe, expect, it } from 'vitest';
import {
  buttonContactPairs,
  dcMotorRuntimeMarkup,
  dcMotorVisualMotion,
  formatMotorRpm,
  gearmotorDiagnosticBodyBounds,
  gearmotorRpmBodyPoint,
  gearmotorRuntimeMarkup,
  gearmotorVisualPresentation,
  lampState,
  motorMotion,
  multimeterRuntimeMarkup,
  ordinaryLedState,
  oscilloscopeRuntimeMarkup,
  piezoRuntimeMarkup,
  potentiometerKnobAngle,
  potentiometerPointerTransform,
  potentiometerRuntimeMarkup,
  regulatedPowerSupplyKnobAngle,
  regulatedPowerSupplyRuntimeMarkup,
  signalGeneratorKnobAngle,
  signalGeneratorRuntimeMarkup,
  rgbLedColour,
  rgbLedDisplayColour,
  rgbLedState,
  rgbLedVisualOpacity,
  resistorBandState,
  sevenSegmentState,
  servoAngle,
  spdtConnections,
  vibrationMotorRuntimeMarkup,
  vibrationMotorVisualMotion,
} from '../production-asset-contracts';

describe('typed Electronics state and animation contracts', () => {
  it('normalises ordinary LED colour, 0-100 brightness and fault state', () => {
    expect(ordinaryLedState('blue', -4)).toEqual({
      colour: 'blue',
      brightness: 0,
      fault: 'none',
    });
    expect(ordinaryLedState('yellow', 101)).toEqual({
      colour: 'yellow',
      brightness: 100,
      fault: 'none',
    });
    expect(ordinaryLedState('red', 55, 'reverse')).toEqual({
      colour: 'red',
      brightness: 55,
      fault: 'reverse',
    });
  });

  it('mixes independent RGB channels for either four-pin common mode', () => {
    expect(rgbLedColour(rgbLedState(100, 50, 0, 'common-anode'))).toBe('rgb(255, 128, 0)');
    expect(rgbLedColour(rgbLedState(0, 100, 100, 'common-cathode'))).toBe('rgb(0, 255, 255)');
    expect(rgbLedDisplayColour(rgbLedState(40, 0, 0, 'common-cathode'))).toBe('rgb(255, 0, 0)');
    expect(rgbLedDisplayColour(rgbLedState(40, 20, 0, 'common-cathode'))).toBe('rgb(255, 128, 0)');
    expect(rgbLedVisualOpacity(rgbLedState(0, 0, 0, 'common-cathode'))).toBe(0);
    expect(rgbLedVisualOpacity(rgbLedState(40, 0, 0, 'common-cathode'))).toBe(0.618);
    expect(rgbLedVisualOpacity(rgbLedState(100, 0, 0, 'common-cathode'))).toBe(0.93);
  });

  it('drives real seven-segment groups and decimal point masks', () => {
    expect([...sevenSegmentState('8', 100, true).active].sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
      'dp',
      'e',
      'f',
      'g',
    ]);
    expect([...sevenSegmentState('1', 34).active]).toEqual(['b', 'c']);
  });

  it('derives four resistor colour bands from resistance and tolerance', () => {
    expect(resistorBandState(220, 5).bands).toEqual(['red', 'red', 'brown', 'gold']);
    expect(resistorBandState(4_700, 5).bands).toEqual(['yellow', 'violet', 'red', 'gold']);
    expect(resistorBandState(1_000_000, 1).bands).toEqual(['brown', 'black', 'green', 'brown']);
  });

  it('models momentary four-pin button and three-pin SPDT connectivity', () => {
    expect(buttonContactPairs(false)).toHaveLength(2);
    expect(buttonContactPairs(true)).toContainEqual(['SW-A1', 'SW-B1']);
    expect(spdtConnections('left')).toEqual([['common', 'throw-left']]);
    expect(spdtConnections('right')).toEqual([['common', 'throw-right']]);
  });

  it('maps potentiometer, lamp, motor and servo inputs to visible motion state', () => {
    // The knob graphic points down at rotate(0), so the sweep is offset by
    // 180°: 0 aims down-left at terminal-1, 1 aims down-right at terminal-2.
    expect(potentiometerKnobAngle(0)).toBe(45);
    expect(potentiometerKnobAngle(0.5)).toBe(180);
    expect(potentiometerKnobAngle(1)).toBe(315);
    expect([0, 0.3, 0.7, 1].map(lampState)).toEqual(['off', 'dim', 'on', 'max']);
    expect(motorMotion(0, 'clockwise')).toMatchObject({
      direction: 'stopped',
      durationSeconds: null,
    });
    expect(motorMotion(1, 'counterclockwise')).toMatchObject({
      direction: 'counterclockwise',
      durationSeconds: 0.2,
    });
    expect(servoAngle(-20)).toBe(0);
    expect(servoAngle(220)).toBe(180);
  });

  it('rotates the two existing owner SVG pointer lines without redrawing the potentiometer', () => {
    const ownerSvg = `<svg viewBox="0 0 144 164"><circle cx="71.5" cy="71" r="49"/><line x1="61" y1="82" x2="42" y2="101" stroke="#132B3A"/><line x1="58.6" y1="84.3" x2="44.2" y2="98.7" stroke="#22435C"/></svg>`;
    const markup = potentiometerRuntimeMarkup(ownerSvg, 0.5);
    expect(markup.match(/transform="rotate\(135 71\.5 71\)"/g)).toHaveLength(2);
    expect(markup).toContain('<circle cx="71.5" cy="71" r="49"/>');
    expect(markup.match(/data-wiper-pointer=""/g)).toHaveLength(2);
    expect([0, 0.25, 1].map(potentiometerPointerTransform)).toEqual([
      'rotate(0 71.5 71)',
      'rotate(67.5 71.5 71)',
      'rotate(270 71.5 71)',
    ]);
    expect(ownerSvg).not.toContain('transform=');
  });

  it('lets calculated sound state drive the existing owner piezo-disc waves', () => {
    const ownerSvg = `<svg viewBox="0 0 240 240">
      <g id="sound-waves" opacity="0.32"><circle r="76"/><animate attributeName="opacity" values="0.2;0.4;0.2" dur="1.4s" repeatCount="indefinite"/></g>
      <g id="component"><circle r="66"/></g>
    </svg>`;
    const markup = piezoRuntimeMarkup(ownerSvg);
    expect(markup).toContain('class="workbench-piezo-owner-waves"');
    expect(markup).toContain('<circle r="76"/>');
    expect(markup).toContain('<g id="component"');
    expect(markup).not.toContain('<animate');
    expect(ownerSvg).toContain('<animate');
    expect(piezoRuntimeMarkup('<svg><circle/></svg>')).toBe('');
  });

  it('styles the existing owner multimeter selector paths without drawing duplicate buttons', () => {
    const ownerSvg = `<svg viewBox="0 0 474 247">
      <path d="M415 72 A13 13 0 1 0 389 72 A13 13 0 1 0 415 72 Z" fill="#F2AE16"/>
      <path d="M397 78 L402 66 L407 78 M399.3 73 H404.7" fill="none"/>
      <path d="M415 107 A13 13 0 1 0 389 107 A13 13 0 1 0 415 107 Z" fill="#4E5251"/>
      <path d="M397 101 L402 113 L407 101" fill="none"/>
      <path d="M415 139 A13 13 0 1 0 389 139 A13 13 0 1 0 415 139 Z" fill="#F2AE16"/>
      <path d="M398.5 145.5 V132.5 H402.8 C405.5 132.5 406.8 134.2 406.8 136.2 C406.8 138.8 404.9 140 402.6 140 H398.5 M402 140 L407 145.5" fill="none"/>
    </svg>`;
    const stopped = multimeterRuntimeMarkup(ownerSvg, 'current', '');
    expect(stopped).toContain('workbench-multimeter-mode-current is-active');
    expect(stopped).toContain('workbench-multimeter-mode-voltage"');
    expect(stopped).not.toContain('workbench-multimeter-reading');
    expect(stopped).not.toContain('<circle');
    expect(stopped.match(/<path/g)).toHaveLength(6);

    const running = multimeterRuntimeMarkup(ownerSvg, 'voltage', '3.000 V');
    expect(running).toContain('workbench-multimeter-mode-voltage is-active');
    expect(running).toContain('class="workbench-multimeter-reading"');
    expect(running).toContain('>3.000 V</text>');
    const resistance = multimeterRuntimeMarkup(ownerSvg, 'resistance', '1.000 kΩ');
    expect(resistance).toContain('workbench-multimeter-mode-resistance is-active');
    expect(resistance).toContain('>1.000 kΩ</text>');
    expect(ownerSvg).not.toContain('workbench-multimeter');
    expect(multimeterRuntimeMarkup('<svg><path d="missing"/></svg>', 'voltage', '')).toBe('');
  });

  it('drives the existing power-supply knobs, switch, indicators and LCD openings', () => {
    const ownerSvg = `<svg viewBox="0 0 294 237">
      <circle cx="266" cy="20" r="4" fill="#D8D8D8" stroke="#BEBEBE" stroke-width="1"/>
      <text x="273" y="23" class="label-small">VC</text>
      <g transform="translate(234 53)"><circle cx="-21.5" cy="0.5" r="3" fill="#4E5251"/></g>
      <circle cx="266" cy="109" r="4" fill="#D8D8D8" stroke="#BEBEBE" stroke-width="1"/>
      <g transform="translate(234 145)"><circle cx="15" cy="15" r="3" fill="#4E5251"/></g>
      <rect x="14" y="202" width="67" height="26" rx="13" fill="#C4C4C4"/>
      <rect x="14" y="202" width="35" height="26" rx="13" fill="#4E5251"/>
      <text x="56" y="218" class="label-off">OFF</text>
    </svg>`;

    expect(regulatedPowerSupplyKnobAngle(0, 30)).toBe(135);
    expect(regulatedPowerSupplyKnobAngle(15, 30)).toBe(270);
    expect(regulatedPowerSupplyKnobAngle(30, 30)).toBe(405);

    const running = regulatedPowerSupplyRuntimeMarkup(ownerSvg, {
      voltageSetpointVolt: 12,
      currentLimitAmp: 0.25,
      outputEnabled: true,
      mode: 'cc',
      voltageDisplay: '2.500 V',
      currentDisplay: '0.250 A',
    });
    expect(running).toContain('workbench-regulated-supply-voltage-knob');
    expect(running).toContain('workbench-regulated-supply-current-knob');
    expect(running).toContain('workbench-regulated-supply-indicator is-cc is-active');
    expect(running).toContain('transform="translate(32 0)"');
    expect(running).toContain('>ON</text>');
    expect(running).toContain('>CV</text>');
    expect(running).not.toContain('>VC</text>');
    expect(running).toContain('>2.500 V</text>');
    expect(running).toContain('>0.250 A</text>');
    expect(ownerSvg).not.toContain('workbench-regulated-supply');

    const off = regulatedPowerSupplyRuntimeMarkup(ownerSvg, {
      voltageSetpointVolt: 5,
      currentLimitAmp: 1,
      outputEnabled: false,
      mode: 'off',
      voltageDisplay: '5.00 V',
      currentDisplay: '1.000 A',
    });
    expect(off).toContain('>OFF</text>');
    expect(off).not.toContain('translate(32 0)');
    expect(off).toContain('>5.00 V</text>');
    expect(off).toContain('>1.000 A</text>');
    expect(
      regulatedPowerSupplyRuntimeMarkup('<svg><rect/></svg>', {
        voltageSetpointVolt: 5,
        currentLimitAmp: 1,
        outputEnabled: true,
        mode: 'cv',
        voltageDisplay: '5.000 V',
        currentDisplay: '0.100 A',
      }),
    ).toBe('');
  });

  it('drives the owner generator controls and the owner oscilloscope screen', () => {
    const generatorOwnerSvg = `<svg viewBox="0 0 579 405">
      <g class="knob" transform="translate(267 82)"><circle cx="0.00" cy="-22.00" r="2.8" fill="#5D6160"/></g>
      <g class="knob" transform="translate(267 174)"><circle cx="18.02" cy="12.62" r="2.8" fill="#5D6160"/></g>
      <g class="knob" transform="translate(267 265)"><circle cx="21.92" cy="-1.92" r="2.8" fill="#5D6160"/></g>
      <rect class="btn" x="338" y="56" width="53" height="53" rx="4"/>
      <rect class="btn" x="405" y="56" width="53" height="53" rx="4"/>
      <rect class="btn" x="472" y="56" width="53" height="53" rx="4"/>
      <path d="M352 93 V72 H362 V83 H372 V93 H378 V72"/>
      <path d="M416 82 C420 70, 428 70, 432 82 C436 94, 444 94, 448 82"/>
      <polyline points="486,90 494,74 506,94 512,82"/>
      <rect x="43" y="321" width="69" height="27" rx="13.5" fill="#C4C4C4"/>
      <rect x="43" y="321" width="35" height="27" rx="13.5" fill="#4E5251"/>
      <text x="85" y="338" fill="#6C6E6E" font-family="Arial,Helvetica,sans-serif" font-size="10" font-weight="700">OFF</text>
    </svg>`;
    expect(signalGeneratorKnobAngle('frequency', 1)).toBe(135);
    expect(signalGeneratorKnobAngle('frequency', 1_000)).toBe(270);
    expect(signalGeneratorKnobAngle('frequency', 1_000_000)).toBe(405);
    const generatorMarkup = signalGeneratorRuntimeMarkup(generatorOwnerSvg, {
      waveform: 'triangle',
      frequencyHz: 1_000,
      amplitudeVpp: 4,
      dcOffsetVolt: -1,
      outputEnabled: true,
    });
    expect(generatorMarkup).toContain('workbench-signal-generator-frequency');
    expect(generatorMarkup).toContain('workbench-signal-generator-triangle is-active');
    expect(generatorMarkup).toContain('transform="translate(34 0)"');
    expect(generatorMarkup).toContain('>ON</text>');
    expect(generatorMarkup).toContain('>1.00 kHz</text>');
    expect(generatorOwnerSvg).not.toContain('workbench-signal-generator');

    const scopeOwnerSvg =
      '<svg viewBox="0 0 545 566"><g id="oscilloscope-component"><rect class="screen" x="60" y="55" width="402" height="402"/></g></svg>';
    const scopeMarkup = oscilloscopeRuntimeMarkup(scopeOwnerSvg, {
      displayEnabled: true,
      voltsPerDivision: 1,
      timePerDivisionMs: 2,
      inputVoltageVolt: 1,
      frequencyHz: 100,
      amplitudeVpp: 4,
      trace: [
        { timeMs: 0, voltageVolt: -1 },
        { timeMs: 5, voltageVolt: 3 },
      ],
    });
    expect(scopeMarkup).toContain('workbench-oscilloscope-trace');
    expect(scopeMarkup).toContain('M60.00 296.00 L462.00 136.00');
    expect(scopeMarkup).toContain('100 Hz · 4.00 Vpp');
    expect(scopeOwnerSvg).not.toContain('workbench-oscilloscope');
  });

  it('marks only the owner motor gear and maps signed RPM to calm visual motion', () => {
    const ownerSvg =
      '<svg viewBox="0 0 284 245"><g id="body"><path d="M0 0"/></g><g id="gear"><path d="M1 1"/></g></svg>';
    const markup = dcMotorRuntimeMarkup(ownerSvg);
    expect(markup).toContain('<g id="body"><path d="M0 0"/></g>');
    expect(markup).toContain('<g id="gear" class="workbench-dc-motor-gear">');
    expect(ownerSvg).not.toContain('class=');
    expect(dcMotorRuntimeMarkup('<svg><g id="body"/></svg>')).toBe('');
    expect(dcMotorVisualMotion(0)).toEqual({ direction: 'stopped', periodSeconds: null });
    expect(dcMotorVisualMotion(3_000)).toEqual({ direction: 'clockwise', periodSeconds: 2.6 });
    expect(dcMotorVisualMotion(5_750)).toEqual({ direction: 'clockwise', periodSeconds: 2.25 });
    expect(dcMotorVisualMotion(-11_500)).toEqual({
      direction: 'counterclockwise',
      periodSeconds: 1.95,
    });
    expect(dcMotorVisualMotion(23_000)).toEqual({
      direction: 'clockwise',
      periodSeconds: 1.75,
    });
    expect(formatMotorRpm(8420.4)).toBe('8420 об/мин');
    expect(formatMotorRpm(-8420.4)).toBe('−8420 об/мин');
    expect(formatMotorRpm(-0.2)).toBe('0 об/мин');
  });

  it('moves only the confirmed vibration-motor body and caps visual aliasing', () => {
    const ownerSvg =
      '<svg viewBox="0 0 120 370"><g id="wire-cores"><path/></g><g id="connector"><rect/></g><g id="motor-body"><circle/></g></svg>';
    const markup = vibrationMotorRuntimeMarkup(ownerSvg);
    expect(markup).toContain('<g id="wire-cores"><path/></g>');
    expect(markup).toContain('<g id="connector" class="workbench-vibration-motor-moving-body">');
    expect(markup).toContain('<g id="motor-body" class="workbench-vibration-motor-moving-body">');
    expect(ownerSvg).not.toContain('class=');
    expect(vibrationMotorRuntimeMarkup('<svg><g id="motor-body"/></svg>')).toBe('');
    expect(vibrationMotorVisualMotion(0, 100)).toEqual({
      active: false,
      periodMilliseconds: 160,
      amplitudeX: 0,
      amplitudeY: 0,
    });
    expect(vibrationMotorVisualMotion(200, 100)).toEqual({
      active: true,
      periodMilliseconds: 100,
      amplitudeX: 3.8,
      amplitudeY: 1.8,
    });
    expect(vibrationMotorVisualMotion(200, 25)).toEqual({
      active: true,
      periodMilliseconds: 133,
      amplitudeX: 2.45,
      amplitudeY: 1.175,
    });
  });

  it('drives only existing TT shaft highlights from deterministic model time', () => {
    const ownerSvg = `<svg viewBox="0 0 514 810"><rect id="rear-bar" x="52" y="186"/><rect id="rear-bar-highlight" x="59" y="190"/><rect id="top-shaft-inner" x="225" y="61"/><g id="bottom-shaft"><rect class="body" x="226" y="656" width="4" height="67"/><rect x="238" y="656" width="1" height="67"/></g></svg>`;
    const markup = gearmotorRuntimeMarkup(ownerSvg);
    expect(markup).toContain('class="workbench-gearmotor-output-bar"');
    expect(markup).toContain('class="workbench-gearmotor-output-bar-highlight"');
    expect(markup).toContain('class="workbench-gearmotor-motor-shaft-highlight"');
    expect(markup).toContain('<rect id="top-shaft-inner" x="225" y="61"');
    expect(markup).not.toContain('workbench-gearmotor-output-axle-highlight');
    expect(ownerSvg).not.toContain('workbench-gearmotor');
    expect(gearmotorRuntimeMarkup('<svg><rect id="top-shaft-inner"/></svg>')).toBe('');

    expect(gearmotorDiagnosticBodyBounds(514, 810)).toEqual({
      minX: 135,
      minY: 99,
      maxX: 329,
      maxY: 529,
    });
    expect(gearmotorDiagnosticBodyBounds(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
    });
    expect(gearmotorRpmBodyPoint(514, 810)).toEqual({ x: 232, y: 200 });
    expect(gearmotorRpmBodyPoint(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ x: 0, y: 0 });

    expect(gearmotorVisualPresentation(1_000, 12_000, 250)).toMatchObject({
      motorDirection: 'clockwise',
      outputDirection: 'clockwise',
    });
    const forward = gearmotorVisualPresentation(1_000, 12_000, 250);
    const reverse = gearmotorVisualPresentation(1_000, -12_000, -250);
    expect(Number.isFinite(forward.motorHighlightShift)).toBe(true);
    expect(Number.isFinite(forward.outputHighlightShift)).toBe(true);
    expect(forward.motorHighlightOpacity).toBeGreaterThanOrEqual(0);
    expect(forward.outputHighlightOpacity).toBeGreaterThanOrEqual(0);
    expect(forward.outputShaftScaleY).toBeGreaterThanOrEqual(0.72);
    expect(forward.outputShaftScaleY).toBeLessThanOrEqual(1);
    expect(Math.abs(forward.outputHighlightShift)).toBeGreaterThan(10);
    expect(forward.motorHighlightShift).not.toBeCloseTo(forward.outputHighlightShift, 4);
    expect(reverse).toMatchObject({
      motorDirection: 'counterclockwise',
      outputDirection: 'counterclockwise',
    });
    expect(reverse.motorHighlightShift).toBeCloseTo(-forward.motorHighlightShift, 10);
    expect(reverse.outputHighlightShift).toBeCloseTo(-forward.outputHighlightShift, 10);
    expect(reverse.motorHighlightOpacity).toBeCloseTo(forward.motorHighlightOpacity, 10);
    expect(reverse.outputHighlightOpacity).toBeCloseTo(forward.outputHighlightOpacity, 10);
    expect(reverse.outputShaftScaleY).toBeCloseTo(forward.outputShaftScaleY, 10);
    const outputEdgeOn = gearmotorVisualPresentation(850, 12_000, 250);
    expect(outputEdgeOn.outputHighlightShift).toBeCloseTo(12, 8);
    expect(outputEdgeOn.outputHighlightOpacity).toBeCloseTo(0, 8);
    expect(outputEdgeOn.outputShaftScaleY).toBeCloseTo(0.72, 8);
    const outputRear = gearmotorVisualPresentation(1_700, 12_000, 250);
    expect(outputRear.outputHighlightShift).toBeCloseTo(0, 8);
    expect(outputRear.outputHighlightOpacity).toBe(0);
    expect(outputRear.outputShaftScaleY).toBeCloseTo(1, 8);
    expect(gearmotorVisualPresentation(5_000, 0, 0)).toEqual({
      motorDirection: 'stopped',
      outputDirection: 'stopped',
      motorHighlightShift: 0,
      motorHighlightOpacity: 0.9,
      outputHighlightShift: 0,
      outputHighlightOpacity: 0.55,
      outputShaftScaleY: 1,
    });
  });
});
