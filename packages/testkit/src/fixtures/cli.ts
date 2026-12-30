import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { TestkitError } from '#/errors';
import { testEnv } from '#/fixtures/env';
import { osHomeEnv, type TestHome } from '#/fixtures/home';
import type { FetchStub } from '#/fixtures/network';
import type { NodeCommand } from '#/fixtures/process';
import { repoPath } from '#/fixtures/repo';

export const KIMI_SERVICE_URL = 'http://kimi-services.example.test';

export const CLI_BUILD_ENV = 'TESTKIT_CLI_BUILD';

export const CLI_ENTRY_ENV = 'TESTKIT_CLI_ENTRY';

export type KimiCliBuild = 'source' | 'dist';

export function kimiServiceStubs(): FetchStub[] {
  return ['client_configs', 'client_configs/batch', 'resource_configs'].map((name) => ({ method: 'POST', url: `${KIMI_SERVICE_URL}/${name}`, status: 404 }));
}

export function kimiCliBuild(value: string | undefined = process.env[CLI_BUILD_ENV]): KimiCliBuild {
  if (value === undefined || value === '' || value === 'source') return 'source';
  if (value === 'dist') return 'dist';
  throw new TestkitError(`${CLI_BUILD_ENV} must be "source" or "dist", got ${JSON.stringify(value)}`);
}

export function installedKimiCliEntry(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const entry = env[CLI_ENTRY_ENV];
  if (entry === undefined || entry === '') return undefined;
  const build = env[CLI_BUILD_ENV];
  if (build !== undefined && build !== '') throw new TestkitError(`Set ${CLI_ENTRY_ENV} or ${CLI_BUILD_ENV}, not both: ${CLI_ENTRY_ENV} is ${JSON.stringify(entry)} and ${CLI_BUILD_ENV} is ${JSON.stringify(build)}`);
  if (!isAbsolute(entry)) throw new TestkitError(`${CLI_ENTRY_ENV} must be an absolute path to an installed dist/main.mjs, got ${JSON.stringify(entry)}`);
  if (!existsSync(entry)) throw new TestkitError(`${CLI_ENTRY_ENV} points at ${entry}, which does not exist`);
  const fromRepo = relative(realpathSync(repoPath()), realpathSync(entry));
  if (fromRepo !== '..' && !fromRepo.startsWith(`..${sep}`) && !isAbsolute(fromRepo)) {
    throw new TestkitError(`${CLI_ENTRY_ENV} points inside the repository (${entry}); install the package outside it, or Node finds the dependencies the package forgot in the workspace node_modules`);
  }
  return entry;
}

export function kimiCliCommand(build?: KimiCliBuild): NodeCommand {
  if (build === undefined) {
    const installed = installedKimiCliEntry();
    if (installed !== undefined) return { entry: installed, env: { NODE_PATH: '' } };
    return kimiCliCommand(kimiCliBuild());
  }
  if (build === 'dist') return { entry: repoPath('apps', 'kimi-code', 'dist', 'main.mjs') };
  return {
    entry: repoPath('apps', 'kimi-code', 'src', 'main.ts'),
    imports: [import.meta.resolve('tsx'), pathToFileURL(repoPath('build', 'register-raw-text-loader.mjs')).href],
    env: {
      TSX_TSCONFIG_PATH: repoPath('apps', 'kimi-code', 'tsconfig.dev.json'),
      KIMI_CODE_DEV_SERVER: '1',
    },
  };
}

export function kimiCliEnv(home: TestHome, set: Readonly<Record<string, string | undefined>> = {}): Record<string, string> {
  return testEnv({
    set: {
      ...osHomeEnv(home.home),
      KIMI_CODE_HOME: home.dataDir,
      KIMI_CODE_BASE_URL: KIMI_SERVICE_URL,
      KIMI_CODE_NO_AUTO_UPDATE: '1',
      KIMI_CODE_TRUST_WORKSPACE: '1',
      ...set,
    },
  });
}
