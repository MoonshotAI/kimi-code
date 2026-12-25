import { createHarness, createSession } from '@moonshot-ai/agent-core-v2';

import { identity, report } from './report';

const loadedAt = performance.now();
const harness = await createHarness({ clientIdentity: identity });
const createdAt = performance.now();
await createSession(harness.context, { cwd: process.cwd() });
report(loadedAt, createdAt);
await harness.close();
