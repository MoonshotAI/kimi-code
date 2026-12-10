import type { AppWorkspaceTaskRun } from '@moonshot-ai/app-core/api';
import type { Translator } from '@moonshot-ai/app-core/contracts';

export function runStateText(t: Translator, state: AppWorkspaceTaskRun['state'], sourceLive: boolean) {
  const label = t('workspace.taskCenter.' + state);
  if (!sourceLive && ['queued', 'handing_off', 'running', 'waiting_approval', 'waiting_result'].includes(state)) {
    return t('workspace.taskCenter.lastRecorded', { state: label });
  }
  return label;
}
