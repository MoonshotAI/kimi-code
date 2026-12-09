import { lstatSync } from 'node:fs';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';

export interface IManagedPolicyTrustChecker {
  readonly _serviceBrand: undefined;
  checkPaths(paths: readonly string[]): ReadonlyMap<string, string>;
}

export const IManagedPolicyTrustChecker: ServiceIdentifier<IManagedPolicyTrustChecker> =
  createDecorator<IManagedPolicyTrustChecker>('managedPolicyTrustChecker');

export interface ManagedFileStat {
  readonly uid: number;
  readonly mode: number;
  isSymbolicLink(): boolean;
  isFile(): boolean;
  isDirectory(): boolean;
}

export function posixTrustViolation(
  stats: ManagedFileStat,
  kind: 'file' | 'directory',
  expectedUid = 0,
): string | undefined {
  if (stats.isSymbolicLink()) return 'symbolic links are not trusted';
  if (kind === 'file' && !stats.isFile()) return 'not a regular file';
  if (kind === 'directory' && !stats.isDirectory()) return 'not a directory';
  if (stats.uid !== expectedUid) return `owned by uid ${stats.uid}, expected uid ${expectedUid}`;
  if ((stats.mode & 0o022) !== 0) {
    return `mode ${(stats.mode & 0o777).toString(8)} allows group/other write access`;
  }
  return undefined;
}

export function windowsTrustViolation(
  stats: ManagedFileStat,
  kind: 'file' | 'directory',
): string | undefined {
  if (stats.isSymbolicLink()) return 'symbolic links or reparse points are not trusted';
  if (kind === 'file' && !stats.isFile()) return 'not a regular file';
  if (kind === 'directory' && !stats.isDirectory()) return 'not a directory';
  return undefined;
}

function createStatTrustChecker(
  check: (stats: ManagedFileStat, kind: 'file' | 'directory') => string | undefined,
): IManagedPolicyTrustChecker {
  return {
    _serviceBrand: undefined,
    checkPaths(paths) {
      const out = new Map<string, string>();
      for (const path of paths) {
        try {
          const stats = lstatSync(path);
          const reason = check(stats, stats.isDirectory() ? 'directory' : 'file');
          if (reason !== undefined) out.set(path, reason);
        } catch (error) {
          out.set(path, error instanceof Error ? error.message : String(error));
        }
      }
      return out;
    },
  };
}

export function createPosixTrustChecker(expectedUid = 0): IManagedPolicyTrustChecker {
  return createStatTrustChecker((stats, kind) => posixTrustViolation(stats, kind, expectedUid));
}

export function createWindowsTrustChecker(): IManagedPolicyTrustChecker {
  return createStatTrustChecker(windowsTrustViolation);
}

export class ManagedPolicyTrustCheckerService implements IManagedPolicyTrustChecker {
  declare readonly _serviceBrand: undefined;
  private readonly checker: IManagedPolicyTrustChecker;

  constructor(@IBootstrapService bootstrap: IBootstrapService) {
    this.checker =
      bootstrap.platform === 'win32' ? createWindowsTrustChecker() : createPosixTrustChecker();
  }

  checkPaths(paths: readonly string[]): ReadonlyMap<string, string> {
    return this.checker.checkPaths(paths);
  }
}

registerScopedService(
  LifecycleScope.App,
  IManagedPolicyTrustChecker,
  ManagedPolicyTrustCheckerService,
  ScopeActivation.OnScopeCreated,
  'managedPolicy',
);
