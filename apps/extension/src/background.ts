import { ext } from './api';
import { createWorker } from './worker';

void createWorker(ext).sweep();
