import { asaSimulationKernel } from './simulation-worker-evaluator';
import {
  installSimulationWorker,
  type ElectronicsSimulationWorkerScope,
} from './simulation-worker-runtime';

// Bind the electrical kernel here. The runtime has no UI or solver dependencies.
installSimulationWorker(self as unknown as ElectronicsSimulationWorkerScope, asaSimulationKernel);
