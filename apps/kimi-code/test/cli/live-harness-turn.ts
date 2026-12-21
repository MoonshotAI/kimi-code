import { mkdir } from 'node:fs/promises';

import { createTestHome } from '@moonshot-ai/testkit/fixtures';

import { runHarnessTurn } from './harness-turn';

const temp = await createTestHome('live-cli-turn');
try {
  const workDir = process.env['KIMI_E2E_WORKDIR'] ?? temp.workspace;
  await mkdir(workDir, { recursive: true });
  const result = await runHarnessTurn({
    homeDir: process.env['KIMI_CODE_HOME'],
    workDir,
    model: process.env['KIMI_E2E_MODEL'],
    prompt: process.env['KIMI_E2E_PROMPT'] ?? 'Reply with a single word: hi',
  });
  if (result.reason !== 'completed') throw new Error(result.error?.message ?? 'Turn ended with ' + result.reason);
  process.stdout.write('SDK turn completed.\n');
} finally {
  await temp.remove();
}
