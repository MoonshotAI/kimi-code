import { createKimiHarness } from '@moonshot-ai/kimi-code-sdk';

import { identity, report } from './report';

const loadedAt = performance.now();
const harness = createKimiHarness({ identity });
const createdAt = performance.now();
await harness.createSession({ workDir: process.cwd() });
report(loadedAt, createdAt);
await harness.close();
