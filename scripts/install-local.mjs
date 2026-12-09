#!/usr/bin/env bun
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const INSTALL_DIR = join(ROOT, '.install');
const RESULT_PATH = join(INSTALL_DIR, 'install-result.json');
const PENDING_PATH = join(INSTALL_DIR, 'pending-restart.json');

function parseArgs(argv) {
  const options = {
    plan: false,
    install: false,
    noDesktop: false,
    tui: undefined,
    desktopInstaller: undefined,
    tuiTarget: undefined,
    desktopTarget: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--plan') options.plan = true;
    else if (arg === '--install') options.install = true;
    else if (arg === '--no-desktop') options.noDesktop = true;
    else if (arg === '--tui') options.tui = argv[++index];
    else if (arg === '--desktop-installer') options.desktopInstaller = argv[++index];
    else if (arg === '--tui-target') options.tuiTarget = argv[++index];
    else if (arg === '--desktop-target') options.desktopTarget = argv[++index];
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        'usage: bun scripts/install-local.mjs --plan|--install [--tui path] [--desktop-installer path] [--tui-target path] [--desktop-target dir] [--no-desktop]\n',
      );
      process.exit(0);
    } else {
      throw new Error(`unknown option ${arg}`);
    }
  }
  if (options.plan === options.install) throw new Error('choose exactly one of --plan or --install');
  return options;
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function findBuiltTui() {
  const target = `${process.platform}-${process.arch}`;
  const candidates = [
    join(ROOT, 'apps/kimi-code/dist-native/bin', target, process.platform === 'win32' ? 'kimi.exe' : 'kimi'),
    join(ROOT, 'apps/kimi-code/dist-native/bin', target, 'kimi'),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function findDesktopInstaller() {
  const dir = join(ROOT, 'apps/desktop/dist-app');
  if (!existsSync(dir)) return;
  const files = readdirSafe(dir)
    .filter((name) => name.endsWith('.exe') && !name.toLowerCase().includes('uninstall'))
    .map((name) => join(dir, name))
    .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files[0];
}

function readdirSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function whereExecutable(name) {
  const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], {
    encoding: 'utf8',
  });
  if (result.status !== 0) return;
  const first = result.stdout.split(/\r?\n/).find((line) => line.trim() !== '');
  return first?.trim();
}

function defaultTuiTarget() {
  if (process.platform !== 'win32') return '/usr/local/bin/kimi';
  const detected = whereExecutable('kimi');
  if (detected !== undefined) return detected;
  const local = process.env['LOCALAPPDATA'];
  if (local === undefined) return;
  return join(local, 'Programs', 'Kimi Code', 'kimi.exe');
}

function defaultDesktopTarget() {
  if (process.platform !== 'win32') return;
  const local = process.env['LOCALAPPDATA'];
  if (local === undefined) return;
  return join(local, 'Programs', 'Kimi Code');
}

function desktopExeIn(dir) {
  if (dir === undefined || !existsSync(dir)) return;
  const candidates = readdirSafe(dir).filter((name) => name.toLowerCase().endsWith('.exe'));
  const preferred = candidates.find((name) => name.toLowerCase().includes('kimi'));
  if (preferred === undefined) return;
  return join(dir, preferred);
}

function resolveIf(value) {
  return value === undefined || value === '' ? undefined : resolve(value);
}

function plan(options) {
  const builtTui = resolveIf(options.tui ?? findBuiltTui());
  const desktopInstaller = options.noDesktop
    ? undefined
    : resolveIf(options.desktopInstaller ?? findDesktopInstaller());
  const tuiTarget = options.tuiTarget ?? defaultTuiTarget();
  const desktopTarget = options.noDesktop
    ? undefined
    : (options.desktopTarget ?? defaultDesktopTarget());
  const installedDesktop = desktopExeIn(desktopTarget);
  const payload = {
    status: 'ready',
    builtTui,
    builtTuiSha256: builtTui !== undefined && existsSync(builtTui) ? sha256(builtTui) : null,
    builtTuiExists: builtTui !== undefined && existsSync(builtTui),
    desktopInstaller,
    desktopInstallerSha256:
      desktopInstaller !== undefined && existsSync(desktopInstaller)
        ? sha256(desktopInstaller)
        : null,
    desktopInstallerExists:
      desktopInstaller !== undefined && existsSync(desktopInstaller),
    tuiTarget,
    tuiTargetExists: tuiTarget !== undefined && existsSync(tuiTarget),
    desktopTarget,
    installedDesktop,
    desktopTargetExists: desktopTarget !== undefined && existsSync(desktopTarget),
    actions: [],
  };
  if (!payload.builtTuiExists) payload.status = 'missing-tui';
  else if (!options.noDesktop && !payload.desktopInstallerExists) payload.status = 'missing-desktop-installer';
  else if (tuiTarget === undefined) payload.status = 'missing-tui-target';
  else {
    payload.actions.push(`backup TUI: ${tuiTarget} -> ${tuiTarget}.bak`);
    payload.actions.push(`swap TUI: ${builtTui} -> ${tuiTarget}`);
    if (!options.noDesktop && desktopInstaller !== undefined) {
      payload.actions.push(`run desktop installer: ${desktopInstaller} /S`);
      payload.actions.push(`backup desktop: ${payload.installedDesktop ?? desktopTarget}`);
    }
    payload.actions.push(`write ${RESULT_PATH}`);
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  return payload.status === 'ready' ? 0 : 1;
}

function install(options) {
  const builtTui = resolveIf(options.tui ?? findBuiltTui());
  if (builtTui === undefined || !existsSync(builtTui)) {
    throw new Error('built TUI not found; build apps/kimi-code first or pass --tui');
  }
  const desktopInstaller = options.noDesktop
    ? undefined
    : resolveIf(options.desktopInstaller ?? findDesktopInstaller());
  if (!options.noDesktop && (desktopInstaller === undefined || !existsSync(desktopInstaller))) {
    throw new Error('desktop installer not found; build apps/desktop first or pass --desktop-installer');
  }
  const tuiTarget = options.tuiTarget ?? defaultTuiTarget();
  if (tuiTarget === undefined) throw new Error('TUI target not found; pass --tui-target');
  const desktopTarget = options.noDesktop
    ? undefined
    : (options.desktopTarget ?? defaultDesktopTarget());
  mkdirSync(INSTALL_DIR, { recursive: true });

  const builtTuiSha256 = sha256(builtTui);
  const tuiBackup = `${tuiTarget}.${String(Date.now())}.bak`;
  if (existsSync(tuiTarget)) {
    copyFileSync(tuiTarget, tuiBackup);
  }
  const stagedTui = `${tuiTarget}.next`;
  mkdirSync(dirname(tuiTarget), { recursive: true });
  copyFileSync(builtTui, stagedTui);
  if (existsSync(tuiTarget)) {
    copyFileSync(tuiTarget, tuiBackup);
  }
  try {
    if (existsSync(tuiTarget)) renameSync(tuiTarget, tuiBackup);
    renameSync(stagedTui, tuiTarget);
  } catch {
    if (existsSync(stagedTui)) copyFileSync(stagedTui, tuiTarget);
  }
  const installedTuiSha256 = sha256(tuiTarget);

  let desktopBackup;
  let installerExitCode;
  let installedDesktopExe;
  if (!options.noDesktop && desktopInstaller !== undefined) {
    installedDesktopExe = desktopExeIn(desktopTarget);
    if (installedDesktopExe !== undefined) {
      desktopBackup = join(INSTALL_DIR, `desktop-${basename(installedDesktopExe)}.bak`);
      copyFileSync(installedDesktopExe, desktopBackup);
    } else if (desktopTarget !== undefined && existsSync(desktopTarget)) {
      desktopBackup = join(INSTALL_DIR, `desktop-${String(Date.now())}.bak`);
      cpSync(desktopTarget, desktopBackup, { recursive: true });
    }
    const installer = spawnSync(desktopInstaller, ['/S'], { stdio: 'inherit', windowsHide: true });
    installerExitCode = installer.status ?? 1;
    installedDesktopExe = desktopExeIn(desktopTarget) ?? installedDesktopExe;
    if (installerExitCode !== 0) {
      throw new Error(`desktop installer exited ${String(installerExitCode)}`);
    }
  }

  const version = versionOf(tuiTarget);
  const result = {
    builtSha256: builtTuiSha256,
    installedSha256: installedTuiSha256,
    version,
    tuiPath: tuiTarget,
    tuiBackup,
    desktopBackup,
    installerExitCode,
    installedDesktopExe,
    installedAt: new Date().toISOString(),
  };
  writeFileSync(RESULT_PATH, `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(
    PENDING_PATH,
    `${JSON.stringify(
      {
        builtTui,
        builtSha256: builtTuiSha256,
        message:
          'Stop the old Kimi Code session, then start the new executable at this path. Run bun scripts/install-local.mjs --install in a new shell when requested.',
      },
      null,
      2,
    )}\n`,
  );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return builtTuiSha256 === installedTuiSha256 ? 0 : 1;
}

function versionOf(exe) {
  const result = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

try {
  const options = parseArgs(process.argv.slice(2));
  process.exitCode = options.plan ? plan(options) : install(options);
} catch (error) {
  process.stderr.write(`✗ install-local: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
