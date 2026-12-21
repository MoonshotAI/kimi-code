import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cases = import.meta.dirname;
const vitest = fileURLToPath(new URL('vitest.mjs', import.meta.resolve('vitest/package.json')));
const env = { ...process.env };
const target = env.KIMI_SERVER_URL;
delete env.TESTKIT_V1_ORIGIN;
delete env.TESTKIT_V1_TOKEN;
delete env.TESTKIT_V1_CWD;
delete env.TESTKIT_V1_REPORT_DIR;
if (target !== undefined) {
  const url = new URL(target);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('KIMI_SERVER_URL must be a server origin. Supply the token separately in KIMI_SERVER_TOKEN.');
  }
  env.TESTKIT_V1_ORIGIN = url.origin;
  env.TESTKIT_V1_TOKEN = env.KIMI_SERVER_TOKEN ?? '';
  env.TESTKIT_V1_CWD = resolve(env.KIMI_SERVER_E2E_CWD ?? process.cwd());
}
if (env.KIMI_SERVER_E2E_REPORT_DIR) env.TESTKIT_V1_REPORT_DIR = resolve(env.KIMI_SERVER_E2E_REPORT_DIR);

const args = [vitest, 'run', 'v1-compatibility.test.ts'];
if (target !== undefined) args.push('--testTimeout=270000');
const result = spawnSync(process.execPath, args, {
  cwd: cases, env, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
