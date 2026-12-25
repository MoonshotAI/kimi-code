import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { run } from './exec.mjs';
import { nativeIntermediatesDir, nativeJsBundlePath } from './paths.mjs';
import { SEA_EXEC_ARGV } from './sea-options.mjs';

const MODEL = 'startup-cache-model';

export function wrapStartupSource(bundle) {
  return `(function (exports, require, module, __filename, __dirname) {${bundle.replace(/^#![^\n]*/, '')}\n})`;
}

export function toOneByteSource(source) {
  if (/String\.raw`[^`]*[^\x00-\xff]/.test(source)) {
    throw new Error('A String.raw template contains characters that cannot be escaped.');
  }
  return source.replace(/\\?[^\x00-\xff]|\\[^]/g, (match) => {
    const unit = match.charCodeAt(match.length - 1);
    return unit > 0xff ? `\\u${unit.toString(16).padStart(4, '0')}` : match;
  });
}

export async function buildStartupAssets() {
  const outDir = resolve(nativeIntermediatesDir(), 'startup');
  const sourcePath = resolve(outDir, 'main.cjs');
  const cachePath = resolve(outDir, 'main.cache');
  await mkdir(outDir, { recursive: true });
  const source = toOneByteSource(wrapStartupSource(await readFile(nativeJsBundlePath(), 'utf8')));
  await writeFile(sourcePath, source, 'latin1');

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
      [...SEA_EXEC_ARGV, resolve(import.meta.dirname, 'record-code-cache.cjs'), sourcePath, cachePath, MODEL],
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
  console.log(`Recorded startup code cache: ${(await stat(cachePath)).size} bytes`);
  return { 'startup/main.cjs': sourcePath, 'startup/main.cache': cachePath };
}
