import { parentPort, workerData } from 'node:worker_threads';
import { verifyWin } from '../domain/bot-verification.js';
parentPort?.postMessage(verifyWin(workerData));
