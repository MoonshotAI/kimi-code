import { execFileSync } from 'node:child_process';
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

export function createPosixTrustChecker(expectedUid = 0): IManagedPolicyTrustChecker {
  return {
    _serviceBrand: undefined,
    checkPaths(paths) {
      const out = new Map<string, string>();
      for (const path of paths) {
        try {
          const stats = lstatSync(path);
          const kind = stats.isDirectory() ? 'directory' : 'file';
          const reason = posixTrustViolation(stats, kind, expectedUid);
          if (reason !== undefined) out.set(path, reason);
        } catch (error) {
          out.set(path, error instanceof Error ? error.message : String(error));
        }
      }
      return out;
    },
  };
}

const WINDOWS_ADMIN_SIDS = ['S-1-5-18', 'S-1-5-32-544'];

const WINDOWS_ACL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$inputJson = [Console]::In.ReadToEnd()
$paths = ConvertFrom-Json $inputJson
$admins = @('${WINDOWS_ADMIN_SIDS.join("', '")}')
$writePattern = 'Write|Modify|FullControl|Delete|ChangePermissions|TakeOwnership'
$results = foreach ($p in $paths) {
  try {
    $item = Get-Item -LiteralPath $p -Force
    if ($item.LinkType -ne $null -and $item.LinkType -ne '') {
      [pscustomobject]@{ path = $p; reason = 'symbolic links or reparse points are not trusted' }
      continue
    }
    $acl = Get-Acl -LiteralPath $p
    $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    if ($admins -notcontains $owner) {
      [pscustomobject]@{ path = $p; reason = "owned by $owner, expected SYSTEM or Administrators" }
      continue
    }
    $bad = $null
    foreach ($ace in $acl.Access) {
      if ($ace.AccessControlType -ne 'Allow') { continue }
      $sid = $ace.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
      if ($admins -contains $sid) { continue }
      if ($ace.FileSystemRights.ToString() -match $writePattern) { $bad = $sid; break }
    }
    if ($bad -ne $null) {
      [pscustomobject]@{ path = $p; reason = "grants write access to non-admin principal $bad" }
    } else {
      [pscustomobject]@{ path = $p; reason = $null }
    }
  } catch {
    [pscustomobject]@{ path = $p; reason = $_.Exception.Message }
  }
}
ConvertTo-Json -Compress @($results)
`;

export function evaluateWindowsAclResults(
  paths: readonly string[],
  rawStdout: string,
): ReadonlyMap<string, string> {
  const parsed: unknown = JSON.parse(rawStdout);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const out = new Map<string, string>();
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const path = (row as Record<string, unknown>)['path'];
    const reason = (row as Record<string, unknown>)['reason'];
    if (typeof path === 'string' && typeof reason === 'string' && reason.length > 0) {
      out.set(path, reason);
    }
  }
  const known = new Set(rows.map((row) => (row as Record<string, unknown>)['path']));
  for (const path of paths) {
    if (!known.has(path)) out.set(path, 'Windows ACL check returned no result');
  }
  return out;
}

function checkWindowsPaths(paths: readonly string[]): ReadonlyMap<string, string> {
  if (paths.length === 0) return new Map();
  try {
    const stdout = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_ACL_SCRIPT],
      { input: JSON.stringify(paths), encoding: 'utf8', timeout: 10_000, windowsHide: true },
    );
    return evaluateWindowsAclResults(paths, stdout);
  } catch (error) {
    const reason = `Windows ACL check failed: ${error instanceof Error ? error.message : String(error)}`;
    return new Map(paths.map((path) => [path, reason]));
  }
}

export class ManagedPolicyTrustCheckerService implements IManagedPolicyTrustChecker {
  declare readonly _serviceBrand: undefined;
  private readonly checker: IManagedPolicyTrustChecker;

  constructor(@IBootstrapService bootstrap: IBootstrapService) {
    this.checker =
      bootstrap.platform === 'win32'
        ? { _serviceBrand: undefined, checkPaths: checkWindowsPaths }
        : createPosixTrustChecker();
  }

  checkPaths(paths: readonly string[]): ReadonlyMap<string, string> {
    return this.checker.checkPaths(paths);
  }
}

registerScopedService(
  LifecycleScope.App,
  IManagedPolicyTrustChecker,
  ManagedPolicyTrustCheckerService,
  ScopeActivation.OnDemand,
  'managedPolicy',
);
