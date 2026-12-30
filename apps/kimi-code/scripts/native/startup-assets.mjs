import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parseSync } from 'oxc-parser';

import { run } from './exec.mjs';
import { nativeEarlyBundlePath, nativeIntermediatesDir, nativeJsBundlePath } from './paths.mjs';
import { SEA_EXEC_ARGV } from './sea-options.mjs';

const MODEL = 'startup-cache-model';

export function wrapStartupSource(bundle) {
  const source = bundle.replace(/^#![^\n]*/, '');
  const { errors, module } = parseSync('main.cjs', source);
  if (errors.length > 0) throw new Error(`The native bundle does not parse: ${errors[0].message}`);
  let end = 0;
  let body = '';
  for (const { start } of module.dynamicImports.toSorted((a, b) => a.start - b.start)) {
    if (!source.startsWith('import(', start)) {
      throw new Error(`Expected a dynamic import at ${start}, found: ${source.slice(start, start + 40)}`);
    }
    body += `${source.slice(end, start)}__importModule`;
    end = start + 'import'.length;
  }
  return `(function (exports, require, module, __filename, __dirname, __importModule) {${body}${source.slice(end)}\n})`;
}

async function recordStartup(name, bundlePath, readyText, mode) {
  const outDir = resolve(nativeIntermediatesDir(), 'startup');
  const sourcePath = resolve(outDir, `${name}.cjs`);
  const cachePath = resolve(outDir, `${name}.cache`);
  await mkdir(outDir, { recursive: true });
  await writeFile(sourcePath, wrapStartupSource(await readFile(bundlePath, 'utf8')));

  const home = await mkdtemp(join(tmpdir(), 'kimi-code-cache-'));
  try {
    await writeFile(
      join(home, 'config.toml'),
      [
        `default_model = "${MODEL}"`,
        `[providers.${MODEL}]`,
        'type = "openai"',
        'base_url = "http://127.0.0.1:9/v1"',
        'api_key = "unused"',
        `[models.${MODEL}]`,
        `provider = "${MODEL}"`,
        `model = "${MODEL}"`,
        'max_context_size = 200000',
        '',
      ].join('\n'),
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('KIMI_') && key !== 'NODE_OPTIONS'),
    );
    await run(
      process.execPath,
      [...SEA_EXEC_ARGV, resolve(import.meta.dirname, 'record-code-cache.cjs'), sourcePath, cachePath, readyText, mode],
      {
        cwd: home,
        env: {
          ...env,
          HOME: home,
          USERPROFILE: home,
          TERM: 'xterm-256color',
          KIMI_CODE_HOME: home,
          KIMI_CODE_BASE_URL: 'http://127.0.0.1:9',
          KIMI_CODE_NO_AUTO_UPDATE: '1',
          KIMI_CODE_TRUST_WORKSPACE: '1',
          KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
          KIMI_DISABLE_TELEMETRY: '1',
        },
      },
    );
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`Recorded the ${name} startup code cache: ${(await stat(cachePath)).size} bytes`);
  return { [`startup/${name}.cjs`]: sourcePath, [`startup/${name}.cache`]: cachePath };
}

export async function buildStartupAssets() {
  return {
    ...(await recordStartup('early', nativeEarlyBundlePath(), '\u001B[?2004h', 'headless')),
    ...(await recordStartup('main', nativeJsBundlePath(), MODEL, 'echo')),
  };
}
