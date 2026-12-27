import { afterAll, beforeAll } from 'vitest';
import { initialize, manifest } from './studio-measurements-engine.js';
import { ttChecks } from './studio-measurements-tt.js';

import { rampChecks } from './studio-measurements-ramp.js';
import { capChecks } from './studio-measurements-cap.js';

beforeAll(initialize, 30000);
afterAll(manifest);
ttChecks();
rampChecks();
capChecks();
