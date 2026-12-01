import type { Command } from 'commander';

import { t } from '#/i18n';

export function registerImportSessionsCommand(
  parent: Command,
  run: () => Promise<number> = async () => {
    // The import screen pulls the harness and pi-tui; load it only when the
    // command actually runs so the CLI entry stays free of both.
    const { runImportSessionsCommand } = await import('./run-screen');
    return runImportSessionsCommand();
  },
): void {
  parent
    .command('import-sessions')
    .description(t('tui.messages.importSessions.cliDescription'))
    .action(async () => {
      try {
        process.exitCode = await run();
      } catch (error) {
        // The action's promise is not awaited by `program.parse`, so a rejecting
        // run would surface as an unhandled rejection instead of a reported
        // failure with a non-zero exit code.
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    });
}

