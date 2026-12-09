import type { Command } from 'commander';

import { t } from '#/i18n';

export function registerLoginCommand(parent: Command): void {
  parent
    .command('login')
    .description(t('cli.commandDescriptions.login'))
    .option('--region <region>', t('cli.optionDescriptions.loginRegion'))
    .option('--provider <provider>', t('cli.optionDescriptions.loginProvider'))
    .action(async (opts: { region?: string; provider?: string }) => {
      try {
        const { parseRegionFlag, runLoginFlow } = await import('./login-flow');
        await runLoginFlow({
          region: opts.region === undefined ? undefined : parseRegionFlag(opts.region),
          provider: opts.provider,
        });
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      }
    });
}
