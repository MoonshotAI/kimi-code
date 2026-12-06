import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const packageRoot = path.resolve(import.meta.dirname, '..');
const tempDir = path.join(packageRoot, '.tmp-api-extractor');
const dtsRoot = path.join(tempDir, 'dts');
const providerClientShimPath = path.join(dtsRoot, 'provider-clients.d.ts');
const tscBinPath = packageBinPath('typescript', 'bin/tsc');
const apiExtractorBinPath = packageBinPath('@microsoft/api-extractor', 'bin/api-extractor');

const workspacePackages = new Map([
  ['@moonshot-ai/agent-core-v2', 'agent-core-v2'],
  ['@moonshot-ai/kimi-code-oauth', 'oauth'],
  ['@moonshot-ai/kimi-i18n', 'i18n'],
  ['@moonshot-ai/i18n-shared', 'i18n-shared'],
  ['@moonshot-ai/klient', 'klient'],
  ['@moonshot-ai/kosong', 'kosong'],
  ['@moonshot-ai/runtime-shared', 'runtime-shared'],
]);
const packageDirs = new Set([...workspacePackages.values(), 'node-sdk']);

const workspaceSpecifierRe = new RegExp(
  `(["'])(#\\/[^"']+|#human\\/[^"']+|(?:${[...workspacePackages.keys()]
    .map((name) => name.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?:\\/[^"']+)?)\\1`,
  'g',
);

try {
  await rm(tempDir, { recursive: true, force: true });
  await run('tsc', tscBinPath, ['-p', 'tsconfig.dts.json']);
  assertDeclarationsEmitted();
  await writeProviderClientShim();
  await rewriteWorkspaceSpecifiers();
  await run('api-extractor', apiExtractorBinPath, ['run', '--local']);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

function packageBinPath(packageName, binPath) {
  return path.join(path.dirname(require.resolve(`${packageName}/package.json`)), binPath);
}

function assertDeclarationsEmitted() {
  const missing = [...packageDirs].filter((dir) => !existsSync(path.join(dtsRoot, dir, 'src')));

  if (missing.length > 0) {
    const includes = missing.map((dir) => `"../${dir}/src/**/*.ts"`).join(', ');
    throw new Error(
      `tsc emitted no declarations for ${missing.join(', ')} — add ${includes} to the tsconfig.dts.json include list, and the package to workspacePackages if it is new`,
    );
  }
}

function run(command, binPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binPath, ...args], {
      cwd: packageRoot,
      stdio: 'inherit',
    });

    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const detail = signal === null ? `exit code ${String(code)}` : `signal ${signal}`;
      reject(new Error(`${command} failed with ${detail}`));
    });
  });
}

async function writeProviderClientShim() {
  await mkdir(dtsRoot, { recursive: true });
  await writeFile(
    providerClientShimPath,
    [
      'export interface Anthropic {}',
      'export interface GoogleGenAI {}',
      'export interface OpenAI {}',
      'export namespace OpenAI {',
      '  export namespace Chat {',
      '    export type ChatCompletion = unknown;',
      '    export type ChatCompletionChunk = unknown;',
      '    export type ChatCompletionCreateParamsNonStreaming = unknown;',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
}

async function rewriteWorkspaceSpecifiers() {
  const files = await findDtsFiles(dtsRoot);
  const emittedFiles = new Set(files.map((file) => path.resolve(file)));

  await Promise.all(
    files.map(async (file) => {
      const packageDir = packageDirForFile(file);
      if (packageDir === undefined) {
        return;
      }

      const text = await Bun.file(file).text();
      const providerClientSpecifier = relativeSpecifier(file, providerClientShimPath);
      const providerClientText = text
        .replaceAll(
          "import Anthropic from '@anthropic-ai/sdk';",
          `import { Anthropic } from '${providerClientSpecifier}';`,
        )
        .replaceAll(
          "import OpenAI from 'openai';",
          `import { OpenAI } from '${providerClientSpecifier}';`,
        )
        .replaceAll(
          "import type OpenAI from 'openai';",
          `import type { OpenAI } from '${providerClientSpecifier}';`,
        )
        .replaceAll(
          "import { GoogleGenAI as GenAIClient } from '@google/genai';",
          `import { GoogleGenAI as GenAIClient } from '${providerClientSpecifier}';`,
        );
      const updated = providerClientText.replaceAll(
        workspaceSpecifierRe,
        (_match, quote, specifier) => {
          const resolved = resolveSpecifier({
            currentFile: file,
            emittedFiles,
            packageDir,
            specifier,
          });

          return `${quote}${relativeSpecifier(file, resolved)}${quote}`;
        },
      );

      if (updated !== text) {
        await writeFile(file, updated);
      }
    }),
  );
}

async function findDtsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return findDtsFiles(entryPath);
      }
      return entry.name.endsWith('.d.ts') ? [entryPath] : [];
    }),
  );

  return files.flat();
}

function packageDirForFile(file) {
  const parts = path.relative(dtsRoot, file).split(path.sep);
  const [packageDir, firstDir] = parts;

  if (packageDir === undefined || firstDir !== 'src' || !packageDirs.has(packageDir)) {
    return undefined;
  }

  return packageDir;
}

function resolveSpecifier({ currentFile, emittedFiles, packageDir, specifier }) {
  if (specifier.startsWith('#human/')) {
    return resolvePackageSubpath({
      emittedFiles,
      srcRoot: path.join(dtsRoot, packageDir, 'src', 'human'),
      subpath: specifier.slice('#human/'.length),
      originalSpecifier: specifier,
    });
  }

  if (specifier.startsWith('#/')) {
    return resolvePackageSubpath({
      emittedFiles,
      srcRoot: srcRootForFile(currentFile, packageDir),
      subpath: specifier.slice(2),
      originalSpecifier: specifier,
    });
  }

  const workspacePackage = workspacePackageForSpecifier(specifier);
  if (workspacePackage === undefined) {
    throw new Error(`Unexpected workspace specifier in ${currentFile}: ${specifier}`);
  }

  return resolvePackageSubpath({
    emittedFiles,
    srcRoot: path.join(dtsRoot, workspacePackage.packageDir, 'src'),
    subpath: workspacePackage.subpath,
    originalSpecifier: specifier,
  });
}

function srcRootForFile(currentFile, packageDir) {
  const srcRoot = path.join(dtsRoot, packageDir, 'src');
  const humanRoot = path.join(srcRoot, 'human');
  const rel = path.relative(humanRoot, currentFile);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) ? humanRoot : srcRoot;
}

function workspacePackageForSpecifier(specifier) {
  for (const [packageName, packageDir] of workspacePackages) {
    if (specifier === packageName) {
      return { packageDir, subpath: 'index' };
    }

    const prefix = `${packageName}/`;
    if (specifier.startsWith(prefix)) {
      return { packageDir, subpath: specifier.slice(prefix.length) };
    }
  }

  return undefined;
}

function resolvePackageSubpath({ emittedFiles, srcRoot, subpath, originalSpecifier }) {
  const directFile = path.resolve(srcRoot, `${subpath}.d.ts`);
  if (emittedFiles.has(directFile) || existsSync(directFile)) {
    return directFile;
  }

  const indexFile = path.resolve(srcRoot, subpath, 'index.d.ts');
  if (emittedFiles.has(indexFile) || existsSync(indexFile)) {
    return indexFile;
  }

  throw new Error(`Unable to resolve ${originalSpecifier} in emitted declarations`);
}

function relativeSpecifier(fromFile, toFile) {
  const fromDir = path.dirname(fromFile);
  const withoutExtension = toFile.slice(0, -'.d.ts'.length);
  let relative = path.relative(fromDir, withoutExtension).replaceAll(path.sep, '/');

  if (!relative.startsWith('.')) {
    relative = `./${relative}`;
  }

  return relative;
}
