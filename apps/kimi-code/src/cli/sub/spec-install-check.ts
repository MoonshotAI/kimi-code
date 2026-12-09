import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Command } from 'commander';

import { t } from '#/i18n';

export interface SpecInstallCheckDeps {
  readonly stdout?: Pick<NodeJS.WriteStream, 'write'>;
  readonly resultPath?: string;
}

interface InstallResult {
  readonly builtSha256?: unknown;
  readonly installedSha256?: unknown;
  readonly version?: unknown;
  readonly desktopBackup?: unknown;
  readonly installerExitCode?: unknown;
  readonly installedDesktopExe?: unknown;
}

export function registerSpecInstallCheckCommand(
  program: Command,
  deps: SpecInstallCheckDeps = {},
): void {
  const stdout = deps.stdout ?? process.stdout;
  program
    .command('spec-install-check')
    .description(t('cli.specInstallCheck.description'))
    .action(() => {
      const path = deps.resultPath ?? resolve(process.cwd(), '.install/install-result.json');
      const failures = check(path);
      for (const line of failures) stdout.write(`${line}\n`);
      stdout.write(
        failures.length === 0
          ? t('cli.specInstallCheck.validSummary', { path })
          : t('cli.specInstallCheck.invalidSummary', { count: failures.length }),
      );
      process.exitCode = failures.length === 0 ? 0 : 1;
    });
}

function check(path: string): string[] {
  if (!existsSync(path)) return [t('cli.specInstallCheck.missingFile', { path })];
  let result: InstallResult;
  try {
    result = JSON.parse(readFileSync(path, 'utf8')) as InstallResult;
  } catch {
    return [t('cli.specInstallCheck.invalidJson', { path })];
  }
  const failures: string[] = [];
  if (typeof result.builtSha256 !== 'string' || result.builtSha256 === '') {
    failures.push(t('cli.specInstallCheck.missingBuiltSha'));
  }
  if (result.builtSha256 !== result.installedSha256) {
    failures.push(t('cli.specInstallCheck.shaMismatch'));
  }
  if (typeof result.version !== 'string' || result.version === '') {
    failures.push(t('cli.specInstallCheck.missingVersion'));
  }
  if (typeof result.desktopBackup !== 'string' || !existsSync(result.desktopBackup)) {
    failures.push(t('cli.specInstallCheck.missingBackup'));
  }
  if (result.installerExitCode !== 0) failures.push(t('cli.specInstallCheck.installerNonZero'));
  if (typeof result.installedDesktopExe !== 'string' || !existsSync(result.installedDesktopExe)) {
    failures.push(t('cli.specInstallCheck.missingDesktopExe'));
  }
  return failures;
}
