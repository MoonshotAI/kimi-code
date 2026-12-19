import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess({ keep: ['KIMI_E2E'], set: { KIMI_LOG_LEVEL: 'off' } });
