import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = resolve(import.meta.dirname, '..', '..');
const tsx = import.meta.resolve('tsx', pathToFileURL(join(repo, 'packages', 'testkit', 'package.json')));
const rawText = pathToFileURL(join(repo, 'build', 'register-raw-text-loader.mjs')).href;
const entry = join(repo, 'apps', 'kimi-code', 'src', 'main.ts');

function countFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
}

function startCli(temp, extraEnv) {
  const started = performance.now();
  const result = spawnSync(process.execPath, ['--import', tsx, '--import', rawText, entry, '--version'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
      TSX_TSCONFIG_PATH: join(repo, 'apps', 'kimi-code', 'tsconfig.dev.json'),
      KIMI_CODE_HOME: join(temp, 'home'),
      ...extraEnv,
    },
  });
  return `${Math.round(performance.now() - started)}ms(status=${result.status})`;
}

for (const mode of ['cache', 'nocache']) {
  const temp = mkdtempSync(join(tmpdir(), 'tk 测-'));
  const env = mode === 'nocache' ? { TSX_DISABLE_CACHE: '1' } : {};
  const starts = [1, 2, 3].map(() => startCli(temp, env));
  const files = countFiles(temp);
  const copy = `${temp}-copy`;
  cpSync(temp, copy, { recursive: true });
  let started = performance.now();
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const syncMs = Math.round(performance.now() - started);
  started = performance.now();
  await rm(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const asyncMs = Math.round(performance.now() - started);
  console.log(`DIAG tsx mode=${mode} starts=${starts.join(',')} files=${files} rmSync=${syncMs}ms rm=${asyncMs}ms`);
}
