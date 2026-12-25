import { report } from './report';

const loadedAt = performance.now();
report(loadedAt, loadedAt);
