import { defineConfig } from 'vitest/config';
import base from '../../vitest.config.js';

// Explicit invocation only. Stock JS/WASM is provisioned by physics-qualification.py.
export default defineConfig({
  resolve: base.resolve ?? {},
  test: {
    include: ['tests/robotics/studio-measurements.test.ts'],
    environment: 'node',
    sequence: { concurrent: false, shuffle: false },
    testTimeout: 360_000,
  },
});
