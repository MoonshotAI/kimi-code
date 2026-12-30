import { Service } from '#/_base/di/service';
import { defineState } from '#/state/state';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionWorkdir } from '#/session/workdir/workdir';

import { ISessionWorkspaceContext, type PathAccessOperation } from './workspaceContext';
import { resolveEffectiveWorkspaceRoots } from './workspaceRoots';
import {
  assertWorkspaceAllowed,
  hostWorkspacePathSemantics,
  isWithinWorkspace,
  resolveWorkspacePath,
} from './workspacePaths';

export const workspaceContextWorkDirKey = defineState<string>('workspaceContext.workDir', () => '');
export const workspaceContextAdditionalDirsKey = defineState<string[]>(
  'workspaceContext.additionalDirs',
  () => [],
);
export const workspaceContextExtraDirsKey = defineState<Readonly<Record<string, readonly string[]>>>(
  'workspaceContext.extraDirs',
  () => ({}),
);
export const workspaceContextExtraEnvKey = defineState<Readonly<Record<string, Readonly<Record<string, string>>>>>(
  'workspaceContext.extraEnv',
  () => ({}),
);

export function mergeWorkspaceDirs(
  base: readonly string[],
  extraBySource: Readonly<Record<string, readonly string[]>>,
): readonly string[] {
  const extraLists = Object.values(extraBySource);
  if (extraLists.length === 0) return base;
  const seen = new Set(base);
  const merged = [...base];
  for (const list of extraLists) {
    for (const dir of list) {
      if (dir.length === 0 || seen.has(dir)) continue;
      seen.add(dir);
      merged.push(dir);
    }
  }
  return merged;
}

export function mergeWorkspaceEnv(
  extraBySource: Readonly<Record<string, Readonly<Record<string, string>>>>,
): Readonly<Record<string, string>> {
  const entries = Object.values(extraBySource);
  if (entries.length === 0) return {};
  const merged: Record<string, string> = {};
  for (const env of entries) {
    for (const [key, value] of Object.entries(env)) {
      merged[key] = value;
    }
  }
  return merged;
}

export class SessionWorkspaceContextService extends Service implements ISessionWorkspaceContext {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionStateService private readonly states: ISessionStateService,
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionProjectInfo private readonly projectInfo: ISessionProjectInfo,
    @ISessionWorkdir private readonly workdir: ISessionWorkdir,
  ) {
    super();
    this.states.contributeState(workspaceContextWorkDirKey);
    this.states.contributeState(workspaceContextAdditionalDirsKey);
    this.states.contributeState(workspaceContextExtraDirsKey);
    this.states.contributeState(workspaceContextExtraEnvKey);
    this.syncRoots();
    this._register(this.projectInfo.onDidChange(() => this.syncRoots()));
  }

  private syncRoots(): void {
    const roots = resolveEffectiveWorkspaceRoots(
      this.ctx,
      { environmentId: this.workdir.environmentId, cwd: this.workdir.cwd },
      this.projectInfo,
    );
    this.states.set(workspaceContextWorkDirKey, roots.workDir);
    this.states.set(workspaceContextAdditionalDirsKey, [...roots.additionalDirs]);
  }

  private get _workDir(): string {
    return this.states.get(workspaceContextWorkDirKey);
  }

  private get _additionalDirs(): readonly string[] {
    return mergeWorkspaceDirs(
      this.states.get(workspaceContextAdditionalDirsKey),
      this.states.get(workspaceContextExtraDirsKey),
    );
  }

  get workDir(): string {
    return this._workDir;
  }

  get additionalDirs(): readonly string[] {
    return this._additionalDirs;
  }

  get envOverrides(): Readonly<Record<string, string>> {
    return mergeWorkspaceEnv(this.states.get(workspaceContextExtraEnvKey));
  }

  setWorkDir(workDir: string): void {
    this.states.set(workspaceContextWorkDirKey, workDir);
  }

  setExtraDirs(source: string, dirs: readonly string[], env?: Readonly<Record<string, string>>): void {
    const nextDirs = { ...this.states.get(workspaceContextExtraDirsKey) };
    if (dirs.length === 0) {
      delete nextDirs[source];
    } else {
      nextDirs[source] = [...dirs];
    }
    this.states.set(workspaceContextExtraDirsKey, nextDirs);

    const nextEnv = { ...this.states.get(workspaceContextExtraEnvKey) };
    if (env === undefined || Object.keys(env).length === 0) {
      delete nextEnv[source];
    } else {
      nextEnv[source] = { ...env };
    }
    this.states.set(workspaceContextExtraEnvKey, nextEnv);
  }

  resolve(rel: string): string {
    return resolveWorkspacePath(hostWorkspacePathSemantics, this._workDir, rel);
  }

  isWithin(absPath: string): boolean {
    return isWithinWorkspace(hostWorkspacePathSemantics, this._workDir, this._additionalDirs, absPath);
  }

  assertAllowed(absPath: string, op: PathAccessOperation): string {
    return assertWorkspaceAllowed(hostWorkspacePathSemantics, this._workDir, this._additionalDirs, absPath, op);
  }
}
