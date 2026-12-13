import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess({ set: { KIMI_LOG_LEVEL: 'off' } });
