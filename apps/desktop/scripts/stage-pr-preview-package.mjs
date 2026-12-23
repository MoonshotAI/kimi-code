import { chmod, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeHostCompat } from './pr-preview-compat.mjs';

const DEFAULT_DESKTOP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PREVIEW_PACKAGE_NAME = '@moonshot-ai/kimi-code-desktop-preview';
const REPOSITORY_FULL_NAME = 'MoonshotAI/kimi-code';
const RUNTIME_PROVIDED_MODULES = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
  'electron',
]);
const DYNAMIC_IMPORT_PATTERN = /(?<![.\w$])import\(\s*([`'"])([^`'"]+)\1\s*\)/g;

function parseCliArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--out-dir') options.outDir = argv[++i];
    else if (token === '--desktop-root') options.desktopRoot = argv[++i];
    else if (token === '--native-artifacts-dir') options.nativeArtifactsDir = argv[++i];
    else if (token === '--pr') options.pr = Number(argv[++i]);
    else if (token === '--commit-sha') options.commitSha = argv[++i];
    else if (token === '--branch') options.branch = argv[++i];
    else if (token === '--title') options.title = argv[++i];
    else if (token === '--head-repo') options.headRepo = argv[++i];
    else throw new Error(`Unknown argument: ${token}`);
  }
  return options;
}

async function copyNativeTargets(nativeArtifactsDir, targetNativeRoot) {
  if (!nativeArtifactsDir || !existsSync(nativeArtifactsDir)) return [];
  const entries = await readdir(nativeArtifactsDir, { withFileTypes: true });
  const platforms = [];
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const sourceDir = join(nativeArtifactsDir, entry.name);
    const destDir = join(targetNativeRoot, entry.name);
    await cp(sourceDir, destDir, { recursive: true });
    if (process.platform !== 'win32') {
      for (const rel of [
        ['screenshot-window-list', 'screenshot-window-list'],
        ['clamshell-tool', 'clamshell-tool'],
      ]) {
        const binPath = join(destDir, ...rel);
        if (existsSync(binPath)) {
          await chmod(binPath, 0o755);
        }
      }
    }
    platforms.push(entry.name);
  }
  return platforms;
}

function packageNameOf(specifier) {
  const segments = specifier.split('/');
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

async function findHostModuleDynamicImports(mainBundleDir) {
  const findings = [];
  const entries = await readdir(mainBundleDir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.cjs')) continue;
    const file = join(entry.parentPath, entry.name);
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(DYNAMIC_IMPORT_PATTERN)) {
      const specifier = match[2];
      if (specifier.startsWith('.') || specifier.startsWith('/')) continue;
      if (RUNTIME_PROVIDED_MODULES.has(specifier) || RUNTIME_PROVIDED_MODULES.has(packageNameOf(specifier))) continue;
      findings.push(`${relative(mainBundleDir, file)}: ${specifier}`);
    }
  }
  return findings.toSorted();
}

export async function stagePrPreviewPackage(options) {
  const desktopRoot = resolve(options.desktopRoot ?? DEFAULT_DESKTOP_ROOT);
  const outDir = resolve(options.outDir ?? join(desktopRoot, 'dist-app', 'pr-preview-pkg'));
  const pr = Number(options.pr);
  if (!Number.isInteger(pr) || pr <= 0) {
    throw new Error(`Invalid PR number: ${String(options.pr)}`);
  }
  const commitSha = String(options.commitSha ?? '').trim();
  if (!/^[0-9a-f]{40}$/i.test(commitSha)) {
    throw new Error(`Invalid 40-char commit SHA: ${commitSha}`);
  }
  const branch = String(options.branch ?? '').trim();
  if (branch === '') {
    throw new Error('Branch name is required');
  }
  const headRepo = String(options.headRepo ?? REPOSITORY_FULL_NAME).trim();
  if (headRepo.toLowerCase() !== REPOSITORY_FULL_NAME.toLowerCase()) {
    throw new Error(`Refusing to stage preview package for non-first-party repo: ${headRepo}`);
  }

  const mainBundleDir = join(desktopRoot, 'out');
  const rendererDistDir = join(desktopRoot, 'desktop-dist');
  const mainEntry = join(mainBundleDir, 'main.cjs');
  const preloadEntry = join(mainBundleDir, 'preload.cjs');
  const rendererEntry = join(rendererDistDir, 'index.html');

  for (const requiredFile of [mainEntry, preloadEntry, rendererEntry]) {
    const info = await stat(requiredFile).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`Missing required build output: ${requiredFile}`);
    }
  }

  const hostModuleImports = await findHostModuleDynamicImports(mainBundleDir);
  if (hostModuleImports.length > 0) {
    throw new Error(
      `PR preview bundle loads host-provided modules with import(), which cannot resolve them from the bundle directory: ${hostModuleImports.join(', ')}. Load them with require(), or keep dynamicImportInCjs disabled for preview bundle builds in tsdown.config.ts.`,
    );
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await cp(mainBundleDir, join(outDir, 'out'), { recursive: true });
  await cp(rendererDistDir, join(outDir, 'desktop-dist'), { recursive: true });

  const nativePlatforms = await copyNativeTargets(
    options.nativeArtifactsDir ? resolve(options.nativeArtifactsDir) : undefined,
    join(outDir, 'native'),
  );

  const compat = computeHostCompat(desktopRoot);
  const builtAt = options.builtAt ?? new Date().toISOString();
  const title = typeof options.title === 'string' && options.title.trim() !== '' ? options.title.trim() : undefined;

  const manifest = {
    schemaVersion: 1,
    repo: REPOSITORY_FULL_NAME,
    headRepo: REPOSITORY_FULL_NAME,
    pr,
    commitSha: commitSha.toLowerCase(),
    branch,
    ...(title ? { title } : {}),
    builtAt,
    desktopVersion: compat.desktopVersion,
    electronVersion: compat.electronVersion,
    electronMajor: compat.electronMajor,
    nodePtyVersion: compat.nodePtyVersion,
    nativeSourceHash: compat.nativeSourceHash,
    nativePlatforms,
    windowsBashLockHash: compat.windowsBashLockHash,
  };

  const files = ['manifest.json', 'out', 'desktop-dist'];
  if (nativePlatforms.length > 0) {
    files.push('native');
  }

  const packageJson = {
    name: PREVIEW_PACKAGE_NAME,
    version: `${compat.desktopVersion}-pr.${pr}.${commitSha.slice(0, 7)}`,
    description: 'Kimi Code Desktop PR preview runtime bundle',
    license: 'Apache-2.0',
    repository: {
      type: 'git',
      url: `git+https://github.com/${REPOSITORY_FULL_NAME}.git`,
    },
    main: 'out/main.cjs',
    files,
  };

  await writeFile(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await writeFile(join(outDir, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');

  return { outDir, manifest, packageJson };
}

const isDirectRun = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const cli = parseCliArgs(process.argv.slice(2));
  await stagePrPreviewPackage({
    outDir: cli.outDir,
    desktopRoot: cli.desktopRoot,
    nativeArtifactsDir: cli.nativeArtifactsDir,
    pr: cli.pr ?? Number(process.env.KIMI_PR_NUMBER),
    commitSha: cli.commitSha ?? process.env.KIMI_PR_HEAD_SHA,
    branch: cli.branch ?? process.env.KIMI_PR_HEAD_REF,
    title: cli.title ?? process.env.KIMI_PR_TITLE,
    headRepo: cli.headRepo ?? process.env.KIMI_PR_HEAD_REPO,
  });
}
