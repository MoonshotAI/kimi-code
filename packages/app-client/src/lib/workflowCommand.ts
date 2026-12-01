import type { Translator } from '@moonshot-ai/app-core/contracts';

/**
 * What `/workflow <args>` resolves to, shaped exactly like the TUI command
 * (`apps/kimi-code/src/tui/commands/workflow.ts`): the command never touches a
 * backend, it only turns the arguments into a prompt the model answers with the
 * Workflow tool.
 */
export type WorkflowCommandPlan =
  | { readonly kind: 'usage'; readonly title: string; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'submit'; readonly prompt: string };

export function resolveWorkflowCommand(args: string, t: Translator): WorkflowCommandPlan {
  const trimmed = args.trim();
  if (trimmed.length === 0) {
    return {
      kind: 'usage',
      title: t('commands.workflow.usageTitle'),
      message: [
        t('commands.workflow.usage'),
        t('commands.workflow.usageList'),
        t('commands.workflow.usageRun'),
        t('commands.workflow.usageStatus'),
        t('commands.workflow.usageCancel'),
        '',
        t('commands.workflow.usageExample'),
        t('commands.workflow.usageExampleCommand'),
      ].join('\n'),
    };
  }

  const lower = trimmed.toLowerCase();

  if (lower === 'list') {
    return { kind: 'submit', prompt: t('commands.workflow.listHint') };
  }

  if (lower.startsWith('status ')) {
    const runId = trimmed.slice(7).trim();
    if (runId.length === 0) return { kind: 'error', message: t('commands.workflow.statusUsage') };
    return { kind: 'submit', prompt: t('commands.workflow.statusHint', { runId }) };
  }

  if (lower.startsWith('cancel ')) {
    const runId = trimmed.slice(7).trim();
    if (runId.length === 0) return { kind: 'error', message: t('commands.workflow.cancelUsage') };
    return { kind: 'submit', prompt: t('commands.workflow.cancelHint', { runId }) };
  }

  const spaceIdx = trimmed.indexOf(' ');
  const name = spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
  const workflowArgs = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();
  const prompt = t('commands.workflow.runHint', { name });
  return { kind: 'submit', prompt: workflowArgs.length > 0 ? `${prompt} ${workflowArgs}` : prompt };
}
