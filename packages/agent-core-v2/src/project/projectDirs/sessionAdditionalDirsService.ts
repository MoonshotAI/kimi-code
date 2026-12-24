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
import type { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import type { IProjectDirs } from './projectDirs';

export class SessionAdditionalDirsService implements ISessionAdditionalDirs {
  declare readonly _serviceBrand: undefined;

  readonly projectInfo: ISessionProjectInfo;
  private readonly changeEmitter = new Emitter<void>();
  private active: readonly string[] = [];
  private unavailable: readonly string[] = [];
  private metadata?: ISessionMetadata;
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

  get missingWarning(): string | undefined {
    if (this.unavailable.length === 0) return undefined;
    return `Skipped additional directories that could not be opened: ${this.unavailable.join(', ')}. They stay saved with this session and are tried again the next time it is resumed.`;
  }

  async restore(stored: readonly string[]): Promise<void> {
    const available: string[] = [];
    const unavailable: string[] = [];
    for (const dir of stored) {
      try {
        available.push(...(await this.localConfig.resolveAdditionalDirs(this.baseDir, [dir])));
      } catch (error) {
        unavailable.push(dir);
        this.log.warn('saved additional directory skipped', { dir, error: String(error) });
      }
    }
    this.unavailable = unavailable;
    this.activate(mergeDirs([], available));
  }

  request(dirs: readonly string[], mode: AdditionalDirsMode): Promise<void> {
    if (dirs.length === 0 && mode === 'add') return Promise.resolve();
    return this.enqueue(async () => {
      const resolved = await this.localConfig.resolveAdditionalDirs(this.baseDir, dirs);
      await this.record(resolved, mode);
      this.apply(resolved, mode);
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

  async attach(metadata: ISessionMetadata): Promise<void> {
    this.metadata = metadata;
    const pending = this.unrecorded;
    if (pending !== undefined) await this.record(pending.dirs, pending.mode);
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }

  private get effectiveDirs(): readonly string[] {
    return mergeDirs(this.project.additionalDirs, this.active);
  }

  private async record(dirs: readonly string[], mode: AdditionalDirsMode): Promise<void> {
    if (dirs.length === 0) return;
    if (this.metadata === undefined) {
      this.unrecorded = { dirs, mode };
      return;
    }
    const stored = (await this.metadata.read()).additionalDirs ?? [];
    const next = mode === 'replace' ? dirs : mergeDirs(stored, dirs);
    if (sameDirs(stored, next)) return;
    await this.metadata.update({ additionalDirs: next }, { touchUpdatedAt: false });
  }

  private apply(dirs: readonly string[], mode: AdditionalDirsMode): void {
    this.unavailable = mode === 'replace' ? [] : withoutDirs(this.unavailable, dirs);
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
