export const VERDICT_OUTCOMES = ['pass', 'fail', 'partial'] as const;
export type VerdictOutcome = (typeof VERDICT_OUTCOMES)[number];

export const VERDICT_SOURCES = ['worker', 'coordinator', 'verifier'] as const;
export type VerdictSource = (typeof VERDICT_SOURCES)[number];

export const VERDICT_GOAL_STATUSES = ['met', 'not_met', 'inconclusive'] as const;
export type VerdictGoalStatus = (typeof VERDICT_GOAL_STATUSES)[number];

export const VERDICT_EVIDENCE_KINDS = ['file', 'command', 'output', 'url', 'other'] as const;
export type VerdictEvidenceKind = (typeof VERDICT_EVIDENCE_KINDS)[number];

export interface VerdictEvidence {
  readonly kind: VerdictEvidenceKind;
  readonly ref: string;
  readonly detail?: string;
}

export interface AssignmentVerdict {
  readonly outcome: VerdictOutcome;
  readonly evidence: readonly VerdictEvidence[];
  readonly source: VerdictSource;
  readonly at: number;
  readonly summary?: string;
}

export interface VerdictInput {
  readonly outcome: VerdictOutcome;
  readonly evidence?: readonly VerdictEvidence[];
  readonly source: VerdictSource;
  readonly at: number;
  readonly summary?: string;
}

export const MAX_VERDICT_EVIDENCE_ITEMS = 32;
export const MAX_VERDICT_REF_LENGTH = 500;
export const MAX_VERDICT_DETAIL_LENGTH = 2_000;
export const MAX_VERDICT_SUMMARY_LENGTH = 2_000;

const EVIDENCE_KIND_SET: ReadonlySet<string> = new Set(VERDICT_EVIDENCE_KINDS);

const GOAL_STATUS_BY_OUTCOME: Readonly<Record<VerdictOutcome, VerdictGoalStatus>> = {
  pass: 'met',
  fail: 'not_met',
  partial: 'inconclusive',
};

function clipText(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max).trimEnd();
}

export function goalStatusForVerdict(outcome: VerdictOutcome): VerdictGoalStatus {
  return GOAL_STATUS_BY_OUTCOME[outcome];
}

export function normalizeVerdictEvidence(
  items: readonly VerdictEvidence[] | undefined,
): readonly VerdictEvidence[] {
  if (items === undefined || items.length === 0) return [];
  const normalized: VerdictEvidence[] = [];
  for (const item of items) {
    if (normalized.length >= MAX_VERDICT_EVIDENCE_ITEMS) break;
    if (!EVIDENCE_KIND_SET.has(item.kind)) continue;
    const ref = clipText(item.ref, MAX_VERDICT_REF_LENGTH);
    if (ref.length === 0) continue;
    const detail =
      item.detail === undefined ? undefined : clipText(item.detail, MAX_VERDICT_DETAIL_LENGTH);
    normalized.push({
      kind: item.kind,
      ref,
      ...(detail === undefined || detail.length === 0 ? {} : { detail }),
    });
  }
  return normalized;
}

export function normalizeVerdict(input: VerdictInput): AssignmentVerdict {
  const evidence = normalizeVerdictEvidence(input.evidence);
  const summary =
    input.summary === undefined ? undefined : clipText(input.summary, MAX_VERDICT_SUMMARY_LENGTH);
  return {
    outcome: input.outcome,
    evidence,
    source: input.source,
    at: input.at,
    ...(summary === undefined || summary.length === 0 ? {} : { summary }),
  };
}

export function formatVerdictEvidenceLines(
  evidence: readonly VerdictEvidence[] | undefined,
): readonly string[] {
  if (evidence === undefined || evidence.length === 0) return [];
  return evidence.map((entry) =>
    entry.detail === undefined
      ? `- [${entry.kind}] ${entry.ref}`
      : `- [${entry.kind}] ${entry.ref}: ${entry.detail}`,
  );
}

export function renderVerdictSummary(verdict: AssignmentVerdict): string {
  const goalStatus = goalStatusForVerdict(verdict.outcome);
  const header = `verdict: ${verdict.outcome} (goal ${goalStatus}, by ${verdict.source}, ${String(verdict.evidence.length)} evidence item(s))`;
  const lines = [header];
  if (verdict.summary !== undefined && verdict.summary.length > 0) {
    lines.push(`summary: ${verdict.summary}`);
  }
  lines.push(...formatVerdictEvidenceLines(verdict.evidence));
  return lines.join('\n');
}
