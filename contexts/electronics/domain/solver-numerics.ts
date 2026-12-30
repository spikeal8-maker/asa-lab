export const CLOSED_RESISTANCE = 1e-4;
export const SHORT_CIRCUIT_CURRENT_A = 5;
export const MOTOR_TRANSIENT_STEP_MS = 1;

export function electricalNumericalQuality(
  solution: readonly number[],
  matrix: readonly (readonly number[])[] | null,
  rhs: readonly number[] | null,
) {
  // MNA creates dense rows and RHS entries, and solveLinear returns a dense solution.
  let numericalResidual = 0;
  if (matrix !== null) {
    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      const row = matrix[rowIndex]!;
      let product = 0;
      for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
        product += row[columnIndex]! * (solution[columnIndex] ?? 0);
      }
      numericalResidual = Math.max(numericalResidual, Math.abs(product - (rhs?.[rowIndex] ?? 0)));
    }
  }
  let numericalScale = 1;
  if (rhs !== null) {
    for (const value of rhs) numericalScale = Math.max(numericalScale, Math.abs(value));
  }
  for (const value of solution) numericalScale = Math.max(numericalScale, Math.abs(value));
  return { numericalResidual, numericalTolerance: 1e-9 * numericalScale };
}

/**
 * Presentation rounding for solved values. The default must stay far below the
 * verification tolerances in `simulation.ts` (1 µA KCL, 1 nV source voltage):
 * the quality check reads these rounded numbers, so rounding at 6 digits
 * leaked up to 0.5 µA per branch and rejected an eight-branch seven-segment
 * display as nonconvergent although the solve itself was exact.
 */
export function round(value: number, digits = 12): number {
  const factor = 10 ** digits;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

/**
 * An open switch or a reverse-biased junction conducts nothing. The linear
 * solve still returns GMIN-scale residue (~pA) there; reporting it as a
 * measured current would be inventing a value, so anything below the
 * deadband — a thousand times tighter than the 1 µA KCL tolerance — is zero.
 */
export const CURRENT_DEADBAND_AMP = 1e-9;
export function roundCurrent(value: number): number {
  return Math.abs(value) < CURRENT_DEADBAND_AMP ? 0 : round(value);
}
