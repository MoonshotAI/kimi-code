import { realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';

import { FSWatcher } from 'chokidar';

import { applyReloadedTuiConfig } from '../commands/reload';
import { currentTuiConfig } from '../commands/config';
import type { SlashCommandHost } from '../commands/dispatch';
import {
  DEFAULT_TUI_CONFIG,
  getTuiConfigPath,
  loadTuiConfig,
  TuiConfigParseError,
  type TuiConfig,
} from '../config';

const DEFAULT_DEBOUNCE_MS = 150;
const TRUE_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_ENV_VALUES = new Set(['0', 'false', 'no', 'off']);

export interface TuiConfigWatchControllerOptions {
  readonly host: SlashCommandHost;
  readonly filePath?: string;
  readonly debounceMs?: number;
}

interface WatchTarget {
  readonly dir: string;
  readonly name: string;
}

function sameWatchTarget(a: WatchTarget | undefined, b: WatchTarget | undefined): boolean {
  if (a === undefined) return b === undefined;
  if (b === undefined) return false;
  return a.dir === b.dir && a.name === b.name;
}

export function resolveWatchEnabled(
  config: unknown,
  envValue: string | undefined = process.env['KIMI_CODE_WATCH'],
): boolean {
  const raw = envValue?.trim().toLowerCase();
  if (raw !== undefined && raw.length > 0) {
    if (FALSE_ENV_VALUES.has(raw)) return false;
    if (TRUE_ENV_VALUES.has(raw)) return true;
  }
  if (typeof config !== 'object' || config === null || !('watch' in config)) return true;
  const section = (config as { readonly watch?: unknown }).watch;
  if (typeof section !== 'object' || section === null || !('enabled' in section)) return true;
  const enabled = (section as { readonly enabled?: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : true;
}

export function tuiConfigSignature(config: TuiConfig): string {
  return JSON.stringify({
    theme: config.theme ?? DEFAULT_TUI_CONFIG.theme,
    tuiMode: config.tuiMode ?? null,
    editorCommand: config.editorCommand ?? null,
    disablePasteBurst: config.disablePasteBurst ?? DEFAULT_TUI_CONFIG.disablePasteBurst,
    copyOnSelect: config.copyOnSelect ?? DEFAULT_TUI_CONFIG.copyOnSelect,
    wheelScrollLines: config.wheelScrollLines ?? null,
    renderLatex: config.renderLatex ?? true,
    cacheExpiryHint: config.cacheExpiryHint ?? DEFAULT_TUI_CONFIG.cacheExpiryHint,
    autoSessionTitle: config.autoSessionTitle ?? DEFAULT_TUI_CONFIG.autoSessionTitle,
    followUpBehavior: config.followUpBehavior ?? null,
    notifications: {
      enabled: config.notifications?.enabled ?? DEFAULT_TUI_CONFIG.notifications.enabled,
      condition: config.notifications?.condition ?? DEFAULT_TUI_CONFIG.notifications.condition,
    },
    upgrade: {
      autoInstall: config.upgrade?.autoInstall ?? DEFAULT_TUI_CONFIG.upgrade.autoInstall,
    },
    statusLine: {
      items: config.statusLine?.items ?? null,
      command: config.statusLine?.command ?? null,
    },
    markdown: {
      mermaid: config.markdown?.mermaid ?? DEFAULT_TUI_CONFIG.markdown?.mermaid ?? 'final',
    },
    transcript: {
      toolCallDensity:
        config.transcript?.toolCallDensity ?? DEFAULT_TUI_CONFIG.transcript.toolCallDensity,
      thinking: config.transcript?.thinking ?? DEFAULT_TUI_CONFIG.transcript.thinking,
    },
  });
}

export class TuiConfigWatchController {
  private readonly host: SlashCommandHost;
  private readonly filePath: string;
  private readonly watchedDir: string;
  private readonly watchedName: string;
  private readonly debounceMs: number;
  private watcher: FSWatcher | undefined;
  private targetWatcher: FSWatcher | undefined;
  private targetWatch: WatchTarget | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options: TuiConfigWatchControllerOptions) {
    this.host = options.host;
    this.filePath = options.filePath ?? getTuiConfigPath();
    this.watchedDir = dirname(this.filePath);
    this.watchedName = basename(this.filePath);
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  sync(): Promise<void> {
    return this.enqueue(() => this.reconcileWatcher());
  }

  dispose(): void {
    this.disposed = true;
    this.clearDebounceTimer();
    const watchers = [this.watcher, this.targetWatcher];
    this.watcher = undefined;
    this.targetWatcher = undefined;
    this.targetWatch = undefined;
    for (const watcher of watchers) {
      if (watcher === undefined) continue;
      void watcher.close().catch(() => undefined);
    }
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.tail.catch(() => undefined).then(async () => {
      if (this.disposed) return;
      await work();
    });
    this.tail = next;
    return next;
  }

  private async isEnabled(): Promise<boolean> {
    const config = await this.host.harness.getConfig().catch(() => undefined);
    return resolveWatchEnabled(config);
  }

  private async reconcileWatcher(): Promise<void> {
    const enabled = await this.isEnabled();
    if (this.disposed) return;
    if (!enabled) {
      await this.stopWatching();
      return;
    }
    await this.ensurePrimaryWatcher();
    if (this.disposed) return;
    await this.reconcileTargetWatcher();
  }

  private async stopWatching(): Promise<void> {
    this.clearDebounceTimer();
    const primary = this.watcher;
    const target = this.targetWatcher;
    this.watcher = undefined;
    this.targetWatcher = undefined;
    this.targetWatch = undefined;
    if (primary !== undefined) await primary.close().catch(() => undefined);
    if (target !== undefined) await target.close().catch(() => undefined);
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer === undefined) return;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
  }

  private createDirWatcher(target: WatchTarget): {
    readonly watcher: FSWatcher;
    readonly ready: Promise<void>;
  } {
    const watcher = new FSWatcher({
      ignoreInitial: true,
      persistent: false,
      followSymlinks: false,
      depth: 0,
    });
    const onEvent = (changedPath: string): void => {
      if (basename(changedPath) !== target.name) return;
      this.scheduleReload();
    };
    watcher.on('add', onEvent);
    watcher.on('change', onEvent);
    watcher.on('unlink', onEvent);
    watcher.on('error', () => undefined);
    const ready = new Promise<void>((resolve) => {
      watcher.once('ready', resolve);
      watcher.once('error', () => resolve());
    });
    watcher.add(target.dir);
    return { watcher, ready };
  }

  private async ensurePrimaryWatcher(): Promise<void> {
    if (this.watcher !== undefined) return;
    const { watcher, ready } = this.createDirWatcher({
      dir: this.watchedDir,
      name: this.watchedName,
    });
    if (this.disposed) {
      void watcher.close().catch(() => undefined);
      return;
    }
    this.watcher = watcher;
    await ready;
  }

  private resolveTargetWatch(): WatchTarget | undefined {
    let realTarget: string;
    let realDir: string;
    try {
      realTarget = realpathSync(this.filePath);
      realDir = realpathSync(this.watchedDir);
    } catch {
      return undefined;
    }
    const dir = dirname(realTarget);
    const name = basename(realTarget);
    if (dir === realDir && name === this.watchedName) return undefined;
    return { dir, name };
  }

  private async reconcileTargetWatcher(): Promise<void> {
    if (this.disposed) return;
    const next = this.resolveTargetWatch();
    if (sameWatchTarget(this.targetWatch, next)) return;
    const previous = this.targetWatcher;
    this.targetWatcher = undefined;
    this.targetWatch = undefined;
    if (previous !== undefined) await previous.close().catch(() => undefined);
    if (next === undefined || this.disposed) return;
    const { watcher, ready } = this.createDirWatcher(next);
    if (this.disposed) {
      void watcher.close().catch(() => undefined);
      return;
    }
    this.targetWatcher = watcher;
    this.targetWatch = next;
    await ready;
  }

  private scheduleReload(): void {
    if (this.disposed) return;
    this.clearDebounceTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.enqueue(() => this.applyExternalChange());
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  private async applyExternalChange(): Promise<void> {
    if (!(await this.isEnabled()) || this.disposed) return;
    await this.reconcileTargetWatcher();
    if (this.disposed) return;
    let next: TuiConfig;
    try {
      next = await loadTuiConfig(this.filePath, (message) => {
        this.host.showStatus(message, 'warning');
      });
    } catch (error) {
      if (error instanceof TuiConfigParseError) {
        this.host.showStatus(`${error.message} Keeping the current TUI config.`, 'warning');
        return;
      }
      this.host.showStatus(`Failed to reload tui.toml: ${String(error)}`, 'warning');
      return;
    }
    if (this.disposed) return;
    if (tuiConfigSignature(next) === tuiConfigSignature(currentTuiConfig(this.host))) return;
    await applyReloadedTuiConfig(this.host, next);
    if (!this.disposed) this.host.showStatus('Applied tui.toml changes.', 'success');
  }
}
