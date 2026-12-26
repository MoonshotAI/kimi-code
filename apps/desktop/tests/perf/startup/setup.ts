import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess();
mkdirSync(join(homedir(), 'Downloads'), { recursive: true });
