import { normalizeDir, workspaceRootKey } from '#/_base/utils/workdir-slug';
import { LOCAL_ENVIRONMENT_ID, type EnvironmentBinding } from '#/environment/environment';
import type { HostEnvironmentInfo } from '#/os/interface/hostEnvironment';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';

export interface EffectiveWorkspaceRoots {
  readonly workDir: string;
  readonly primaryDir?: string;
  readonly additionalDirs: readonly string[];
  readonly followsPrimary: boolean;
}

export function resolveEffectiveWorkspaceRoots(
  session: Pick<ISessionContext, 'workspaceId' | 'cwd'>,
  binding: EnvironmentBinding | undefined,
  workspace: Pick<ISessionProjectInfo, 'ISessionProjectInfo' | 'additionalDirs'>,
  host?: Pick<HostEnvironmentInfo, 'cwd' | 'homeDir'>,
): EffectiveWorkspaceRoots {
  const environmentId = binding?.environmentId ?? LOCAL_ENVIRONMENT_ID;
  const local = environmentId === LOCAL_ENVIRONMENT_ID;
  const primaryDir = local ? workspace.ISessionProjectInfo[session.workspaceId] : undefined;
  const followsPrimary = local && binding?.cwd === undefined && primaryDir !== undefined;
  const workDir =
    binding?.cwd ?? (local ? (primaryDir ?? session.cwd) : (host?.cwd ?? host?.homeDir ?? session.cwd));
  const workDirKey = workspaceRootKey(workDir);
  const seen = new Set([workDirKey]);
  const additionalDirs: string[] = [];
  for (const dir of [primaryDir, ...workspace.additionalDirs]) {
    if (dir === undefined) continue;
    const key = workspaceRootKey(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    additionalDirs.push(dir);
  }
  return { workDir, primaryDir, additionalDirs, followsPrimary };
}

export function normalizeSessionDirs<
  T extends { readonly cwd?: string; readonly environmentId?: string; readonly environmentCwd?: string },
>(session: T): T {
  if ((session.environmentId ?? LOCAL_ENVIRONMENT_ID) !== LOCAL_ENVIRONMENT_ID) return session;
  return {
    ...session,
    ...(typeof session.cwd === 'string' ? { cwd: normalizeDir(session.cwd) } : {}),
    ...(typeof session.environmentCwd === 'string'
      ? { environmentCwd: normalizeDir(session.environmentCwd) }
      : {}),
  };
}
