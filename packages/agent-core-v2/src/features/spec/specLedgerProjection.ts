import type { SpecLedger, SpecLedgerStatus } from './specLedger';

export interface SpecLedgerRequirementCoverage {
  id: string;
  taskIds: readonly string[];
  done: boolean;
}

export function ledgerTaskStatuses(ledger: SpecLedger): Readonly<Record<string, SpecLedgerStatus>> {
  return Object.fromEntries(ledger.tasks.map((task) => [task.id, task.status]));
}

export function ledgerPendingTaskIds(ledger: SpecLedger): string[] {
  return ledger.tasks
    .filter((task) => task.status !== 'DONE')
    .map((task) => task.id);
}

export function ledgerRequirementCoverage(ledger: SpecLedger): SpecLedgerRequirementCoverage[] {
  const statuses = ledgerTaskStatuses(ledger);
  return ledger.requirements.map((requirement) => ({
    id: requirement.id,
    taskIds: requirement.taskIds,
    done: requirement.taskIds.length > 0 && requirement.taskIds.every((id) => statuses[id] === 'DONE'),
  }));
}
