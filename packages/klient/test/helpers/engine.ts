import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bootstrap, logSeed, resolveLoggingConfig, type ClientKind } from '@moonshot-ai/agent-core-v2';

export const TEST_CLIENT_IDENTITY = {
  productName: 'klient-test',
  version: '0.0.0-test',
  platform: 'test',
} as const;

export interface TestEngine {
  readonly homeDir: string;
  readonly app: ReturnType<typeof bootstrap>['app'];
}

export async function makeEngine(prefix = 'klient-test-engine-', surface?: ClientKind): Promise<TestEngine> {
  const homeDir = await mkdtemp(join(tmpdir(), prefix));
  await writeFile(join(homeDir, 'config.toml'), '[prompt_prediction]\nenabled = false\n', 'utf8');
  const { app } = bootstrap({
    homeDir,
    clientIdentity: TEST_CLIENT_IDENTITY,
    args: surface === undefined ? {} : { clientKind: surface },
  }, [
    ...logSeed(resolveLoggingConfig({ homeDir, env: process.env })),
  ]);
  return { homeDir, app };
}
