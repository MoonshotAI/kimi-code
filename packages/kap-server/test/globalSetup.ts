import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TestProject } from 'vitest/node';

import { startServer } from '../src/start';
import { fakeModelCatalog } from './helpers/fakeModelCatalog';
import { fixedTokenAuth } from './helpers/fixedAuth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { PERSISTENCE_MINIDB_READMODEL_ENV } from '@moonshot-ai/agent-core-v2/persistence/configSection';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

export const SHARED_SERVER_TOKEN = 'test-token';

export default async function globalSetup(project: TestProject): Promise<() => Promise<void>> {
  delete process.env[PERSISTENCE_MINIDB_READMODEL_ENV];
  const home = await mkdtemp(join(tmpdir(), 'kimi-kap-server-shared-home-'));
  const server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
    authTokenService: fixedTokenAuth(SHARED_SERVER_TOKEN),
    seeds: [[IProviderCatalogService, fakeModelCatalog()]],
  });
  project.provide('sharedServer', {
    base: `http://127.0.0.1:${server.port}`,
    token: SHARED_SERVER_TOKEN,
  });
  return async () => {
    await server.close();
    await removeDirectory(home);
  };
}
