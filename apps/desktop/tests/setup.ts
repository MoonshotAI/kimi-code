import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess({ keep: ['KIMI_NSIS_PATH'] });
