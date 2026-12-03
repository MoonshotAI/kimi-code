import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest';

useIsolatedTestProcess({ set: { KIMI_DISABLE_TELEMETRY: undefined } });
