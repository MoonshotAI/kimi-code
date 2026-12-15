import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

// oxlint-disable-next-line react/rules-of-hooks -- useIsolatedTestProcess registers Vitest hooks for the test file, not a React hook
useIsolatedTestProcess();
