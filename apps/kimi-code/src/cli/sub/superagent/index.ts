import { type Command } from 'commander';

import { t } from '#/i18n';

import { DEFAULT_SERVER_PORT, parsePort } from '../web/shared';

const DEFAULT_LOG_LINES = 50;

export function registerSuperAgentCommand(program: Command): void {
  const superagent = program
    .command('superagent')
    .description(t('cli.commandDescriptions.superagent'))
    .addHelpText('after', `\n${t('cli.superagent.examples')}\n`);

  superagent
    .command('start')
    .description(t('cli.commandDescriptions.superagentStart'))
    .option('--daemon', t('cli.superagent.daemonOption'), false)
    .option(
      '--port <port>',
      t('cli.superagent.portOption', { port: String(DEFAULT_SERVER_PORT) }),
      String(DEFAULT_SERVER_PORT),
    )
    .action(async (options: { daemon?: boolean; port?: string }) => {
      await run(async () => {
        const port = parsePort(options.port, '--port', DEFAULT_SERVER_PORT);
        const { defaultSuperAgentDeps, handleStart } = await import('./command');
        return handleStart({ daemon: options.daemon === true, port }, defaultSuperAgentDeps());
      });
    });

  superagent
    .command('status')
    .description(t('cli.commandDescriptions.superagentStatus'))
    .action(async () => {
      await run(async () => {
        const { defaultSuperAgentDeps, handleStatus } = await import('./command');
        return handleStatus(defaultSuperAgentDeps());
      });
    });

  superagent
    .command('stop')
    .description(t('cli.commandDescriptions.superagentStop'))
    .option('--server', t('cli.superagent.serverOption'), false)
    .action(async (options: { server?: boolean }) => {
      await run(async () => {
        const { defaultSuperAgentDeps, handleStop } = await import('./command');
        return handleStop({ server: options.server === true }, defaultSuperAgentDeps());
      });
    });

  superagent
    .command('host')
    .description(t('cli.commandDescriptions.superagentHost'))
    .option('--stdio', t('cli.superagent.stdioOption'), false)
    .action(async (options: { stdio?: boolean }) => {
      await run(async () => {
        if (options.stdio !== true) {
          throw new Error(t('cli.superagent.stdioRequired'));
        }
        const { runSuperAgentHost } = await import('./host');
        return runSuperAgentHost();
      });
    });

  superagent
    .command('logs')
    .description(t('cli.commandDescriptions.superagentLogs'))
    .option(
      '--lines <lines>',
      t('cli.superagent.linesOption', { lines: String(DEFAULT_LOG_LINES) }),
      String(DEFAULT_LOG_LINES),
    )
    .action(async (options: { lines?: string }) => {
      await run(async () => {
        // `Number.parseInt` stops at the first non-digit, so `--lines 20x`
        // would silently tail 20 lines. Only a plain decimal integer counts.
        const raw = (options.lines ?? '').trim();
        const lines = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
        if (!Number.isSafeInteger(lines) || lines <= 0) {
          throw new Error(t('cli.superagent.linesInvalid', { value: options.lines ?? '' }));
        }
        const { defaultSuperAgentDeps, handleLogs } = await import('./command');
        return handleLogs({ lines }, defaultSuperAgentDeps());
      });
    });
}

async function run(action: () => Promise<number>): Promise<void> {
  try {
    process.exitCode = await action();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
