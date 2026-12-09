import type { SpecVerdictSummary } from './specRun';

export const SPEC_RUN_ORIGIN = { kind: 'system_trigger', name: 'spec_run_continuation' } as const;

export function buildSpecRunPrompt(input: {
  readonly dir: string;
  readonly round: number;
  readonly lastVerdict?: SpecVerdictSummary;
  readonly batch?: readonly string[];
  readonly batchIndex?: number;
}): string {
  const lines = [
    'The spec-goal run is active. The approved spec contract is frozen: Do not edit requirements.md, design.md or tasks.md.',
    `Spec directory: ${input.dir}`,
    '',
    'Work through tasks.md in order and record progress in progress.md. Run the acceptance checks yourself before submitting.',
    'Do not stop to report progress; the runtime continues you automatically. Do not weaken tests, delete assertions or mark completion yourself.',
    'When you believe every requirement and task is verifiably met, call SpecSubmitForReview with a detailed acceptance report. The report must cover every task id and include the command or steps, the actual result and the evidence.',
  ];
  if (input.batch !== undefined && input.batch.length > 0) {
    lines.push(
      '',
      `Implementation batch${input.batchIndex === undefined ? '' : ` ${String(input.batchIndex + 1)}`}: ${input.batch.join(', ')}. Finish this batch before the next.`,
    );
  }
  if (input.lastVerdict !== undefined && !input.lastVerdict.ok) {
    lines.push(
      '',
      `Round ${String(input.round)} verification failed. Address these items; do not argue with the reviewer:`,
      '<untrusted_verifier_findings>',
      escapeFindings(input.lastVerdict.reason),
      ...input.lastVerdict.missing.map((item) => `- ${escapeFindings(item)}`),
      '</untrusted_verifier_findings>',
    );
  }
  return lines.join('\n');
}

function escapeFindings(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}