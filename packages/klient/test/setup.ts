import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess({ keep: ['KIMI_SERVER_URL', 'KIMI_SERVER_E2E_REPORT_DIR', 'KIMI_SERVER_E2E_CASE_NAME'] });
