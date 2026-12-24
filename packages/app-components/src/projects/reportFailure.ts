import { warningsStore } from '@moonshot-ai/app-client/stores';

export function reportFailure(t: (key: string, named: Record<string, unknown>) => string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  warningsStore().pushWarning({ severity: 'error', title: t('projectDetails.actionFailed', { reason }) });
}
