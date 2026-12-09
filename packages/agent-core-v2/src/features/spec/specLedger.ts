import { z } from 'zod';

export const SPEC_LEDGER_FILE = 'ledger.json';

export const specLedgerStatusSchema = z.enum(['PENDING', 'DONE', 'BLOCKED', 'UNKNOWN']);

export type SpecLedgerStatus = z.infer<typeof specLedgerStatusSchema>;

export const specLedgerEvidenceSchema = z.object({
  round: z.number().int().positive(),
  blob: z.string().min(1),
  section: z.string().min(1),
  command: z.string().min(1),
  exitCode: z.number().int(),
  fileLine: z.string().min(1),
});

export type SpecLedgerEvidence = z.infer<typeof specLedgerEvidenceSchema>;

export const specLedgerTaskSchema = z.object({
  id: z.string().min(1),
  status: specLedgerStatusSchema,
  attempts: z.number().int().nonnegative(),
  evidence: z.array(specLedgerEvidenceSchema),
});

export type SpecLedgerTask = z.infer<typeof specLedgerTaskSchema>;

export const specLedgerRequirementSchema = z.object({
  id: z.string().min(1),
  taskIds: z.array(z.string().min(1)),
});

export type SpecLedgerRequirement = z.infer<typeof specLedgerRequirementSchema>;

export const specLedgerSchema = z.object({
  version: z.literal(1),
  specId: z.string().min(1),
  revisionSha256: z.string().min(1),
  tasks: z.array(specLedgerTaskSchema),
  requirements: z.array(specLedgerRequirementSchema),
});

export type SpecLedger = z.infer<typeof specLedgerSchema>;

export interface SpecVerificationItem {
  taskId: string;
  ok: boolean;
  command?: string;
  exitCode?: number;
  fileLine?: string;
}

export interface SpecVerificationRound {
  round: number;
  blob: string;
  items: readonly SpecVerificationItem[];
}

export interface SpecLedgerRoundResult {
  ledger: SpecLedger;
  errors: string[];
}

export interface SpecLedgerRecoveryInput {
  specId: string;
  revisionSha256: string;
  taskIds: readonly string[];
  latestVerification?: SpecVerificationRound | null;
}

export interface SpecLedgerRecoveryResult {
  ledger: SpecLedger;
  blocked: true;
  reason: 'ledger_missing' | 'ledger_corrupt';
}

export function createSpecLedger(input: {
  specId: string;
  revisionSha256: string;
  taskIds: readonly string[];
  requirements?: readonly SpecLedgerRequirement[];
}): SpecLedger {
  return {
    version: 1,
    specId: input.specId,
    revisionSha256: input.revisionSha256,
    tasks: input.taskIds.map((id) => ({
      id,
      status: 'PENDING',
      attempts: 0,
      evidence: [],
    })),
    requirements: [...(input.requirements ?? [])],
  };
}

export function parseSpecLedger(text: string): SpecLedger | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const result = specLedgerSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function serializeSpecLedger(ledger: SpecLedger): string {
  return JSON.stringify(ledger, null, 2);
}

export function hasStructuredEvidence(item: SpecVerificationItem): boolean {
  return (
    item.ok &&
    typeof item.command === 'string' &&
    item.command.trim() !== '' &&
    Number.isInteger(item.exitCode) &&
    item.exitCode === 0 &&
    typeof item.fileLine === 'string' &&
    item.fileLine.trim() !== ''
  );
}

export function applySpecVerificationRound(
  ledger: SpecLedger,
  round: SpecVerificationRound,
): SpecLedgerRoundResult {
  const errors: string[] = [];
  const tasks = ledger.tasks.map((task) => ({
    ...task,
    evidence: [...task.evidence],
  }));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const seen = new Set<string>();

  for (const item of round.items) {
    if (seen.has(item.taskId)) {
      errors.push(`${item.taskId}: duplicate item in round ${String(round.round)}`);
      continue;
    }
    seen.add(item.taskId);
    const task = byId.get(item.taskId);
    if (task === undefined) {
      errors.push(`${item.taskId}: unknown task id`);
      continue;
    }
    if (!item.ok) {
      task.status = 'PENDING';
      task.attempts += 1;
      continue;
    }
    if (!hasStructuredEvidence(item)) {
      task.status = 'PENDING';
      task.attempts += 1;
      errors.push(`${item.taskId}: DONE requires command, exitCode 0, and fileLine`);
      continue;
    }
    task.status = 'DONE';
    task.evidence.push({
      round: round.round,
      blob: round.blob,
      section: item.taskId,
      command: item.command ?? '',
      exitCode: item.exitCode ?? 0,
      fileLine: item.fileLine ?? '',
    });
  }

  return { ledger: { ...ledger, tasks }, errors };
}

export function ledgerIsComplete(ledger: SpecLedger): boolean {
  return ledger.tasks.length > 0 && ledger.tasks.every((task) => task.status === 'DONE');
}

export function recoverSpecLedger(input: SpecLedgerRecoveryInput): SpecLedgerRecoveryResult {
  const latest = input.latestVerification;
  const byId = new Map<string, SpecLedgerTask>();
  for (const id of input.taskIds) {
    byId.set(id, { id, status: 'UNKNOWN', attempts: 0, evidence: [] });
  }
  if (latest !== undefined && latest !== null) {
    const seen = new Set<string>();
    for (const item of latest.items) {
      if (seen.has(item.taskId)) continue;
      seen.add(item.taskId);
      const task = byId.get(item.taskId);
      if (task === undefined) continue;
      if (!hasStructuredEvidence(item)) continue;
      task.status = 'DONE';
      task.evidence.push({
        round: latest.round,
        blob: latest.blob,
        section: item.taskId,
        command: item.command ?? '',
        exitCode: item.exitCode ?? 0,
        fileLine: item.fileLine ?? '',
      });
    }
  }
  return {
    ledger: {
      version: 1,
      specId: input.specId,
      revisionSha256: input.revisionSha256,
      tasks: [...byId.values()],
      requirements: [],
    },
    blocked: true,
    reason: latest === undefined || latest === null ? 'ledger_missing' : 'ledger_corrupt',
  };
}
