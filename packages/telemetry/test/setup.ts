import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess({ set: { KIMI_DISABLE_TELEMETRY: undefined } });
