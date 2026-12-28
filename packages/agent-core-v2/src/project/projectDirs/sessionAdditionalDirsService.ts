import type { IDisposable } from '#/_base/di/lifecycle';
import { ErrorCodes, isError2 } from '#/errors';
import { Emitter, Event } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import { workspaceRootKey } from '#/_base/utils/workdir-slug';
import type { IProjectLocalConfigService } from '#/app/projectLocalConfig/projectLocalConfig';
import type {
  AdditionalDirsMode,
  ISessionAdditionalDirs,
  SessionAddDirInput,
  SessionAddDirResult,
} from '#/session/additionalDirs/additionalDirs';
import type { SessionWarningEntry } from '#/session/additionalDirs/sessionWarnings';
import type { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import type { IProjectDirs } from './projectDirs';

export class SessionAdditionalDirsService implements ISessionAdditionalDirs {
  declare readonly _serviceBrand: undefined;

  readonly projectInfo: ISessionProjectInfo;
  private readonly changeEmitter = new Emitter<void>();
  private active: readonly string[] = [];
  private unavailable: readonly string[] = [];
  private saved: readonly string[] = [];
  private metadata?: ISessionMetadata;
  private lockListener?: IDisposable;
  private unrecorded?: { readonly dirs: readonly string[]; readonly mode: AdditionalDirsMode };
  private mutationTail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly project: IProjectDirs,
    private readonly localConfig: Pick<IProjectLocalConfigService, 'resolveAdditionalDirs'>,
    private readonly baseDir: string,
    private readonly log: ILogService,
  ) {
    const effectiveDirs = (): readonly string[] => this.effectiveDirs;
    this.projectInfo = {
      _serviceBrand: undefined,
      ready: project.ready,
      onDidChange: Event.any(project.onDidChange, this.changeEmitter.event),
      get additionalDirs() {
        return effectiveDirs();
      },
      get primaryByWorkspace() {
        return project.primaryByWorkspace;
      },
    };
  }

  get dirs(): readonly string[] {
    return this.active;
  }

  get missing(): readonly string[] {
    return this.unavailable;
  }

  get missingWarning(): SessionWarningEntry | undefined {
    const project = this.project.skippedDirs;
    if (project.length === 0 && this.unavailable.length === 0) return undefined;
    const paths = new Map(project.map((path) => [workspaceRootKey(path), path]));
    const session = this.unavailable.map((path) => paths.get(workspaceRootKey(path)) ?? path);
    const skipped = [...new Set([...project, ...session])];
    const recovery = [
      ...(project.length ? ['Reload the project after restoring directories listed in local.toml.'] : []),
      ...(session.length ? ['Directories saved with this session are retried the next time it is resumed.'] : []),
    ].join(' ');
    return {
      code: 'additional-dirs-missing',
      severity: 'warning',
      details: { project_paths: [...project], session_paths: session },
      message: `Skipped additional directories that could not be opened: ${skipped.join(', ')}. ${recovery}`,
    };
  }

  async restore(saved: readonly string[], mode: AdditionalDirsMode): Promise<void> {
    this.saved = saved;
    if (mode === 'replace') return;
    const { available, unavailable } = await this.resolveSaved(saved);
    this.unavailable = unavailable;
    this.activate(mergeDirs([], available));
  }

  request(dirs: readonly string[], mode: AdditionalDirsMode): Promise<void> {
    if (dirs.length === 0 && mode === 'add') return Promise.resolve();
    return this.enqueue(async () => {
      const requested = withoutDirs(dirs, this.saved);
      const known = withoutDirs(dirs, requested);
      const resolved = await this.localConfig.resolveAdditionalDirs(this.baseDir, requested);
      const { available, unavailable } = await this.resolveSaved(known);
      const opened = inOrderOf(dirs, [...available, ...resolved]);
      await this.record(inOrderOf(dirs, [...opened, ...unavailable]), mode);
      this.apply(opened, mode, unavailable);
    });
  }

  add(input: SessionAddDirInput): Promise<SessionAddDirResult> {
    return this.enqueue(async () => {
      if (input.persist ?? true) {
        const { persisted, unshared } = await this.project.addDir({ path: input.path });
        await this.record(unshared, 'add');
        this.apply(unshared, 'add');
        return { additionalDirs: this.effectiveDirs, persisted };
      }
      const resolved = await this.localConfig.resolveAdditionalDirs(this.project.primary, [input.path]);
      await this.record(resolved, 'add');
      this.apply(resolved, 'add');
      return { additionalDirs: this.effectiveDirs, persisted: false };
    });
  }

  async attach(metadata: ISessionMetadata, onDidHoldLock: Event<unknown>): Promise<void> {
    this.metadata = metadata;
    await this.recordPending();
    this.lockListener = onDidHoldLock(() => {
      if (this.unrecorded === undefined) return;
      void this.enqueue(() => this.recordPending()).catch((error: unknown) => {
        this.log.warn('additional directories not saved with the session', { error: String(error) });
      });
    });
  }

  dispose(): void {
    this.lockListener?.dispose();
    this.changeEmitter.dispose();
  }

  private get effectiveDirs(): readonly string[] {
    return mergeDirs(this.project.additionalDirs, this.active);
  }

  private async resolveSaved(
    dirs: readonly string[],
  ): Promise<{ readonly available: readonly string[]; readonly unavailable: readonly string[] }> {
    const available: string[] = [];
    const unavailable: string[] = [];
    for (const dir of dirs) {
      try {
        available.push(...(await this.localConfig.resolveAdditionalDirs(this.baseDir, [dir])));
      } catch (error) {
        unavailable.push(dir);
        this.log.warn('saved additional directory skipped', { dir, error: String(error) });
      }
    }
    return { available, unavailable };
  }

  private async recordPending(): Promise<void> {
    const pending = this.unrecorded;
    if (pending === undefined) return;
    this.unrecorded = undefined;
    await this.record(pending.dirs, pending.mode);
  }

  private async record(dirs: readonly string[], mode: AdditionalDirsMode): Promise<void> {
    if (dirs.length === 0) return;
    if (this.metadata === undefined) {
      this.postpone(dirs, mode);
      return;
    }
    const stored = (await this.metadata.read()).additionalDirs ?? [];
    const next = mode === 'replace' ? dirs : mergeDirs(stored, dirs);
    if (!sameDirs(stored, next)) {
      try {
        await this.metadata.update({ additionalDirs: next }, { touchUpdatedAt: false });
      } catch (error) {
        if (!isError2(error) || error.code !== ErrorCodes.SESSION_OCCUPIED) throw error;
        this.postpone(dirs, mode);
        this.log.warn('additional directories not saved yet; session is in use by another client', { dirs });
        return;
      }
    }
    this.saved = next;
  }

  private postpone(dirs: readonly string[], mode: AdditionalDirsMode): void {
    this.unrecorded = mode === 'replace' || this.unrecorded === undefined
      ? { dirs, mode }
      : { dirs: mergeDirs(this.unrecorded.dirs, dirs), mode: this.unrecorded.mode };
  }

  private apply(dirs: readonly string[], mode: AdditionalDirsMode, unavailable: readonly string[] = []): void {
    this.unavailable = mode === 'replace'
      ? unavailable
      : mergeDirs(withoutDirs(this.unavailable, dirs), unavailable);
    this.activate(mode === 'replace' ? dirs : mergeDirs(this.active, dirs));
  }

  private activate(dirs: readonly string[]): void {
    const before = this.effectiveDirs;
    this.active = dirs;
    if (!sameDirs(before, this.effectiveDirs)) this.changeEmitter.fire();
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutationTail.then(work, work);
    this.mutationTail = run.catch(() => undefined);
    return run;
  }
}

export function withoutDirs(dirs: readonly string[], excluded: readonly string[]): readonly string[] {
  const excludedKeys = new Set(excluded.map(workspaceRootKey));
  return dirs.filter((dir) => !excludedKeys.has(workspaceRootKey(dir)));
}

function inOrderOf(order: readonly string[], dirs: readonly string[]): readonly string[] {
  const position = new Map(order.map((dir, index) => [workspaceRootKey(dir), index]));
  return dirs.toSorted((a, b) => (position.get(workspaceRootKey(a)) ?? order.length) - (position.get(workspaceRootKey(b)) ?? order.length));
}

function mergeDirs(base: readonly string[], added: readonly string[]): readonly string[] {
  const merged = [...base];
  const seen = new Set(base.map(workspaceRootKey));
  for (const dir of added) {
    const key = workspaceRootKey(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(dir);
  }
  return merged;
}

function sameDirs(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((dir, index) => dir === b[index]);
}
