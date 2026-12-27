import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import {
  asPrPreviewActiveInfo,
  type PrPreviewActiveInfo,
  type PrPreviewOpenWindowResult,
} from '../../shared/pr-preview';
import { writeAtomicJsonSync } from '../app/atomic-json';
import { loadUiState } from '../app/ui-state';
import { log } from '../diagnostics/log';
import { extraPrPreviewUserDataDir } from './pr-preview-state';

export const EXTRA_PR_PREVIEW_WINDOW_ENV = 'KIMI_DESKTOP_PR_PREVIEW_WINDOW';

export interface ExtraPrPreviewWindowPayload {
  bundleDir: string;
  userDataDir: string;
  active: PrPreviewActiveInfo;
}

export interface ExtraPrPreviewProcessDeps {
  userDataDir?: string;
  isPackaged?: boolean;
  appPath?: string;
  spawnImpl?: typeof spawn;
}

interface LiveExtraWindow {
  child: ChildProcess;
  info: PrPreviewActiveInfo;
}

const liveWindows = new Map<string, LiveExtraWindow>();

export function extraPrPreviewWindowTitle(active: PrPreviewActiveInfo): string {
  return `PR #${active.pr} (${active.shortSha}) 预览`;
}

export function parseExtraPrPreviewWindowPayload(raw: string | undefined): ExtraPrPreviewWindowPayload | null {
  if (raw === undefined || raw.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record['bundleDir'] !== 'string' || record['bundleDir'] === '') return null;
  if (typeof record['userDataDir'] !== 'string' || record['userDataDir'] === '') return null;
  const active = asPrPreviewActiveInfo(record['active']);
  if (active === null) return null;
  return { bundleDir: record['bundleDir'], userDataDir: record['userDataDir'], active };
}

function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

export function liveExtraPreviewShas(): Set<string> {
  const shas = new Set<string>();
  for (const [sha, entry] of liveWindows) {
    if (isRunning(entry.child)) shas.add(sha);
  }
  return shas;
}

function seedExtraUserData(hostUserDataDir: string, extraUserDataDir: string): void {
  const targetFile = join(extraUserDataDir, 'ui-state.json');
  if (existsSync(targetFile)) return;
  const seed = { ...loadUiState(join(hostUserDataDir, 'ui-state.json')), onboarded: true };
  delete seed.pendingSessionContinue;
  writeAtomicJsonSync(targetFile, seed);
}

export function openExtraPrPreviewProcess(
  input: { bundleDir: string; active: PrPreviewActiveInfo },
  deps: ExtraPrPreviewProcessDeps = {},
): PrPreviewOpenWindowResult {
  const key = input.active.commitSha;
  const existing = liveWindows.get(key);
  if (existing !== undefined && isRunning(existing.child)) {
    return { status: 'opened', info: existing.info };
  }

  const hostUserDataDir = deps.userDataDir ?? app.getPath('userData');
  const extraUserDataDir = extraPrPreviewUserDataDir(hostUserDataDir, input.active.pr, key);
  seedExtraUserData(hostUserDataDir, extraUserDataDir);

  const isPackaged = deps.isPackaged ?? app.isPackaged;
  const appPath = deps.appPath ?? app.getAppPath();
  const args = [
    `--user-data-dir=${extraUserDataDir}`,
    ...(!isPackaged ? [appPath] : []),
  ];

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['KIMI_RENDERER_DEV_URL'];
  delete env['KIMI_DESKTOP_RENDERER_URL'];
  delete env['KIMI_DESKTOP_DEV_SUPERVISOR'];
  const payload = {
    bundleDir: input.bundleDir,
    userDataDir: extraUserDataDir,
    active: input.active,
    title: extraPrPreviewWindowTitle(input.active),
    realMainPath: join(input.bundleDir, 'out', 'main.cjs'),
  };
  env[EXTRA_PR_PREVIEW_WINDOW_ENV] = JSON.stringify(payload);

  const spawnImpl = deps.spawnImpl ?? spawn;
  let child: ChildProcess;
  try {
    child = spawnImpl(process.execPath, args, { env, stdio: 'ignore' });
  } catch (error) {
    log.error('[pr-preview] failed to spawn additional preview window', error);
    return {
      status: 'error',
      code: 'unavailable',
      message: 'Failed to launch the additional preview window',
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const remove = (): void => {
    if (liveWindows.get(key)?.child === child) {
      liveWindows.delete(key);
    }
  };
  child.once('exit', remove);
  child.once('error', (error) => {
    log.warn(`[pr-preview] additional preview window process error: ${error.message}`);
    remove();
  });
  child.unref();
  liveWindows.set(key, { child, info: input.active });
  return { status: 'opened', info: input.active };
}

export function stopExtraPrPreviewProcesses(): void {
  for (const entry of liveWindows.values()) {
    if (isRunning(entry.child)) {
      entry.child.kill();
    }
  }
  liveWindows.clear();
}
