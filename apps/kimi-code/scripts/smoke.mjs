import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const { values } = parseArgs({ options: { entry: { type: 'string' } } });
const bundlePath = resolve(values.entry ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'main.mjs'));
const appPath = resolve(dirname(bundlePath), 'app.mjs');
const appRoot = resolve(dirname(bundlePath), '..');
const loadRecorderPath = fileURLToPath(new URL('record-module-loads.mjs', import.meta.url));
const CLIPBOARD_LOADED_WHEN_A_DISPLAY_IS_PRESENT = /\/node_modules\/@mariozechner\/clipboard(-[^/]+)?\//;
const webIndexPath = resolve(appRoot, 'web-dist', 'index.html');
const packageJson = JSON.parse(await readFile(resolve(appRoot, 'package.json'), 'utf-8'));
const expectedVersion = packageJson.version;

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function ensureBundleExists() {
  try {
    await stat(bundlePath);
    if (values.entry === undefined) await stat(appPath);
  } catch {
    fail(`Bundle not found at ${bundlePath}. Run \`pnpm build\` first.`);
  }
}

async function ensureRuntimeAssetsExist() {
  try {
    await stat(webIndexPath);
  } catch {
    fail(`Environment asset not found at ${webIndexPath}. Run \`pnpm build\` first.`);
  }
}

async function runBundle(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bundlePath, ...args], {
      cwd: appRoot,
      maxBuffer: 1024 * 1024 * 16,
    });
    return `${stdout}${stderr}`;
  } catch (error) {
    const detail = [error.stdout?.trim(), error.stderr?.trim(), error.message]
      .filter(Boolean)
      .join('\n');
    fail(`Bundle smoke failed: node ${bundlePath} ${args.join(' ')}\n${detail}`);
  }
}

async function filesLoadedBy(args) {
  const directory = await mkdtemp(join(tmpdir(), 'kimi-smoke-'));
  const recordPath = join(directory, 'loads.json');
  try {
    await execFileAsync(process.execPath, ['--import', pathToFileURL(loadRecorderPath).href, bundlePath, ...args], {
      cwd: appRoot,
      env: { ...process.env, KIMI_CODE_SMOKE_LOADS_FILE: recordPath },
    });
    const { loaded, natives } = JSON.parse(await readFile(recordPath, 'utf-8'));
    return [...loaded.filter((url) => url.startsWith('file:')).map((url) => fileURLToPath(url)), ...natives];
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function assertVersionLoadsOnlyTheBundle() {
  const outside = (await filesLoadedBy(['--version'])).filter(
    (file) => ![bundlePath, appPath].includes(resolve(file)) && !CLIPBOARD_LOADED_WHEN_A_DISPLAY_IS_PRESENT.test(file.replaceAll('\\', '/')),
  );
  if (outside.length === 0) return;
  fail(
    [
      `"kimi --version" loaded ${outside.length} file(s) from outside the bundle:`,
      ...outside.map((file) => `- ${file}`),
      'Every start of the CLI pays for these, and an installed CLI has no node_modules to find them in.',
      'Bundle the module, or load it only in the command that needs it.',
    ].join('\n'),
  );
}

async function assertNextStartIsCompiled() {
  try {
    await stat(appPath);
  } catch {
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), 'kimi-smoke-cache-'));
  try {
    await execFileAsync(process.execPath, [bundlePath, '--version'], {
      cwd: appRoot,
      env: {
        ...process.env,
        KIMI_CODE_CACHE_DIR: directory,
        NODE_COMPILE_CACHE: undefined,
        NODE_DISABLE_COMPILE_CACHE: undefined,
        NODE_V8_COVERAGE: undefined,
      },
    });
    const saved = await readdir(join(directory, 'compile'), { recursive: true, withFileTypes: true }).catch(() => []);
    const sizes = await Promise.all(saved.filter((entry) => entry.isFile()).map((entry) => stat(join(entry.parentPath, entry.name))));
    if (!sizes.some((file) => file.size > 1024 * 1024)) fail(`"kimi --version" left no compiled code for the next start in ${directory}/compile.`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function assertIncludes(output, expected, command) {
  if (!output.includes(expected)) {
    fail(`Bundle smoke output for "${command}" did not include "${expected}".\n${output}`);
  }
}

await ensureBundleExists();
await ensureRuntimeAssetsExist();

const versionOutput = await runBundle(['--version']);
assertIncludes(versionOutput, expectedVersion, '--version');
await assertVersionLoadsOnlyTheBundle();
await assertNextStartIsCompiled();

const helpOutput = await runBundle(['--help']);
assertIncludes(helpOutput, 'Usage: kimi', '--help');

const exportHelpOutput = await runBundle(['export', '--help']);
assertIncludes(exportHelpOutput, 'Usage: kimi export', 'export --help');

const webHelpOutput = await runBundle(['web', '--help']);
assertIncludes(webHelpOutput, 'Usage: kimi web', 'web --help');

console.log(`Bundle smoke passed: ${bundlePath}`);
