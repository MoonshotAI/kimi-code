import type { CronTaskSnapshot } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';

import { CronPanelComponent, type CronTaskView } from '../components/dialogs/cron-panel';
import type { SlashCommandHost } from './dispatch';

function toCronTaskView(task: CronTaskSnapshot): CronTaskView {
  return {
    id: task.id,
    cron: task.cron,
    prompt: task.prompt,
    recurring: task.recurring,
    nextFireAt: task.nextFireAt,
  };
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function handleCronCommand(host: SlashCommandHost, args: string): Promise<void> {
  const subcommand = args.trim().toLowerCase();
  if (subcommand.length > 0 && subcommand !== 'list') {
    host.showError(t('tui.cron.usage'));
    return;
  }

  const session = host.session;
  if (session === undefined) {
    host.showError(t('tui.cron.requiresSession'));
    return;
  }

  const loadTasks = async (): Promise<readonly CronTaskView[]> => {
    const result = await session.getCronTasks();
    return result.tasks.map(toCronTaskView);
  };

  let tasks: readonly CronTaskView[];
  try {
    tasks = await loadTasks();
  } catch (error) {
    host.showError(t('tui.cron.loadFailed', { message: formatError(error) }));
    return;
  }

  host.mountEditorReplacement(
    new CronPanelComponent({
      tasks,
      terminalRows: () => host.state.terminal.rows,
      onRefresh: loadTasks,
      onCreate: async (input) => toCronTaskView(await session.createCronTask(input)),
      onDelete: (id) => session.deleteCronTask(id),
      onClose: () => {
        host.restoreEditor();
      },
      onError: (message) => {
        host.showError(message);
      },
    }),
  );
}
