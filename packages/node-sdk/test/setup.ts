import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest';

useIsolatedTestProcess({ set: { KIMI_LOG_LEVEL: 'off' } });
