import type { Command } from 'commander';

import { t } from '#/i18n';

import type { DoctorDeps } from './doctor';

export function registerDoctorCommand(parent: Command, deps?: Partial<DoctorDeps>): void {
  const doctor = parent
    .command('doctor')
    .description(t('cli.commandDescriptions.doctor'))
    .action(async () => {
      const { runDoctorCli } = await import('./doctor');
      await runDoctorCli({}, deps);
    });

  doctor
    .command('config')
    .description(t('cli.commandDescriptions.doctorConfig'))
    .argument('[path]', t('cli.optionDescriptions.doctorConfigPath'))
    .action(async (path: string | undefined) => {
      const { runDoctorCli } = await import('./doctor');
      await runDoctorCli({ target: 'config', path }, deps);
    });

  doctor
    .command('tui')
    .description(t('cli.commandDescriptions.doctorTui'))
    .argument('[path]', t('cli.optionDescriptions.doctorTuiPath'))
    .action(async (path: string | undefined) => {
      const { runDoctorCli } = await import('./doctor');
      await runDoctorCli({ target: 'tui', path }, deps);
    });
}
