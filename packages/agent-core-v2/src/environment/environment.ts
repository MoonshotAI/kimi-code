import type { Event } from '#/_base/event';
import type { ShellPathBridge } from '#/_base/execEnv/shellPathBridge';
import type { HostEnvironmentInfo } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostProcessService } from '#/os/interface/hostProcess';

export type EnvironmentStatus = 'pending' | 'connecting' | 'ready' | 'disconnected' | 'disposed';
export type EnvironmentCapability = 'fs' | 'process';

export const LOCAL_ENVIRONMENT_ID = 'local';

export interface EnvironmentBinding {
  readonly environmentId: string;
  readonly cwd?: string;
}

export function environmentBindingId(environmentId: string, cwd?: string): string {
  return cwd === undefined ? environmentId : `${environmentId}\0${cwd}`;
}

export interface EnvironmentIdentity extends EnvironmentBinding {
  readonly generation: string;
}

export interface EnvironmentPath {
  readonly separator: '/' | '\\';
  readonly delimiter: ':' | ';';
  isAbsolute(path: string): boolean;
  join(...paths: readonly string[]): string;
  relative(from: string, to: string): string;
  resolve(...paths: readonly string[]): string;
  basename(path: string): string;
  dirname(path: string): string;
}

export interface EnvironmentWorkspaceRoots {
  readonly workDir: string;
  readonly additionalDirs?: readonly string[];
}

export interface EnvironmentWorkspaceMapper {
  mapRoots(roots: EnvironmentWorkspaceRoots): EnvironmentWorkspaceRoots;
}

export interface Environment {
  readonly identity: EnvironmentIdentity;
  readonly capabilities: ReadonlySet<EnvironmentCapability>;
  readonly host?: HostEnvironmentInfo;
  readonly path?: EnvironmentPath;
  readonly workspace?: EnvironmentWorkspaceMapper;
  readonly shellPathBridge?: ShellPathBridge;
  readonly fs?: IHostFileSystem;
  readonly process?: IHostProcessService;
  readonly status: EnvironmentStatus;
  readonly onDidChangeStatus: Event<EnvironmentStatus>;
  readonly whenReady?: Promise<void>;
  readonly connectError?: string;
  connect?(): Promise<void>;
  dispose(): void | Promise<void>;
}

export interface TrackOptions {
  /** End the processes this one leaves behind when the session closes or the host exits. */
  readonly endLeftovers?: boolean;
  /** Asked when the host exits: true leaves the process running instead of force-killing it. */
  readonly keepOnExit?: () => boolean;
  /** Fires when the answer of `keepOnExit` may have changed. */
  readonly onDidChangeKeepOnExit?: Event<void>;
}

export interface EnvironmentLease {
  readonly environment: Environment;
  track<T extends { dispose(): void | Promise<void> }>(resource: T, sessionId?: string, options?: TrackOptions): T;
  dispose(): void;
}

export async function realpathExistingPrefix(
  fs: Pick<IHostFileSystem, 'realpath'>,
  path: EnvironmentPath,
  abs: string,
  isMissing: (error: unknown) => boolean,
): Promise<string> {
  const tail: string[] = [];
  let current = abs;
  for (let i = 0; i < 256; i++) {
    try {
      const real = await fs.realpath(current);
      return tail.length === 0 ? real : path.join(real, ...tail.toReversed());
    } catch (error) {
      if (!isMissing(error)) throw error;
      const parent = path.dirname(current);
      if (parent === current) return abs;
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return abs;
}
