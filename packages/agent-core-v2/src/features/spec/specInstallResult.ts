export interface SpecInstallResult {
  readonly builtSha256: string;
  readonly installedSha256: string;
  readonly version: string;
  readonly installerExitCode: number;
}

export function installResultIssue(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return 'install result is not an object';
  const record = value as Record<string, unknown>;
  if (typeof record['builtSha256'] !== 'string' || record['builtSha256'] === '') {
    return 'install result has no builtSha256';
  }
  if (typeof record['installedSha256'] !== 'string' || record['installedSha256'] === '') {
    return 'install result has no installedSha256';
  }
  if (record['builtSha256'] !== record['installedSha256']) {
    return 'builtSha256 and installedSha256 differ';
  }
  if (typeof record['version'] !== 'string' || record['version'] === '') {
    return 'install result has no version';
  }
  if (record['installerExitCode'] !== 0) return 'desktop installer did not exit 0';
  return undefined;
}
