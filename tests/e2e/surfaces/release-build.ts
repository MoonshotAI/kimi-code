import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { repoPath, type NodeCommand, type TestHome } from '@moonshot-ai/testkit/fixtures';

import type { ReleaseChannel } from '../support/verbs';

const CANARY_BUILD = '-canary.20261225000000-0123abc';
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

interface BuiltApp {
  readonly source: string;
  readonly program: string;
  readonly entry: string;
  readonly build: string;
}

const CLI: BuiltApp = { source: 'kimi-code', program: 'dist', entry: 'main.mjs', build: 'pnpm run build' };
const DESKTOP: BuiltApp = { source: 'desktop', program: 'out', entry: 'main.cjs', build: 'pnpm --filter kimi-code-app run build' };

export function releaseVersion(version: string, channel: ReleaseChannel): string {
  if (!STABLE_VERSION.test(version)) throw new Error(`The version in the repository is ${version}; both release channels are built from a plain x.y.z version.`);
  return channel === 'canary' ? `${version}${CANARY_BUILD}` : version;
}

export async function cliRelease(home: TestHome, channel: ReleaseChannel): Promise<NodeCommand> {
  return { entry: join(await installRelease(home, channel, CLI), CLI.program, CLI.entry) };
}

export function desktopRelease(home: TestHome, channel: ReleaseChannel): Promise<string> {
  return installRelease(home, channel, DESKTOP);
}

async function installRelease(home: TestHome, channel: ReleaseChannel, app: BuiltApp): Promise<string> {
  const source = repoPath('apps', app.source);
  const installed = join(home.root, `${app.source}-${channel}`);
  if (existsSync(join(installed, 'package.json'))) return installed;
  const built = join(source, app.program, app.entry);
  if (!existsSync(built)) throw new Error(`${built} does not exist; a scenario with releaseChannel starts the built app, so build it first with "${app.build}".`);
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')) as { readonly version: string };
  await mkdir(installed);
  await cp(join(source, app.program), join(installed, app.program), { recursive: true });
  for (const item of await readdir(source, { withFileTypes: true })) {
    if (item.isDirectory() && item.name !== app.program) await symlink(join(source, item.name), join(installed, item.name), 'junction');
  }
  await writeFile(join(installed, 'package.json'), `${JSON.stringify({ ...manifest, version: releaseVersion(manifest.version, channel) }, null, 2)}\n`);
  return installed;
}
