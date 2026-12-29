import { renderPrompt } from '#/_base/utils/render-prompt';
import type { WireLineRange } from '#/wire/record';

import recoverTemplate from './recover.md?raw';

export const CONTEXT_RECOVERY_HEADING = '## Context Recovery';

const footerStart = recoverTemplate.indexOf(CONTEXT_RECOVERY_HEADING);
const summaryTemplate = recoverTemplate.slice(0, footerStart);
const footerTemplate = recoverTemplate.slice(footerStart);
export const COMPACTION_SUMMARY_PREFIX = summaryTemplate.split('${summary}')[0]!.trimEnd();

export function buildCompactionSummaryText(
  summary: string,
  options: { preservedStepNote?: string; recoveryFooter?: string } = {},
): string {
  const body = renderPrompt(summaryTemplate, {
    summary: summary.trim() || '(no summary available)',
    preserved_step_note: options.preservedStepNote ?? '',
  }).trimEnd();
  return options.recoveryFooter === undefined ? body : `${body}\n\n${options.recoveryFooter}`;
}

export interface ContextRecoveryPointer {
  readonly journalPath: string;
  readonly windows: readonly WireLineRange[];
}

export function renderContextRecoveryPointer(pointer: ContextRecoveryPointer): string {
  const windows = pointer.windows;
  const summarized = windows.length - 1;
  const lines = windows.map((range, index) => {
    const label = `window ${String(index + 1)}: lines ${String(range.start)}–${String(range.end)}`;
    return index === summarized ? `${label}   ← the conversation this note summarizes` : label;
  });
  const nextStart = windows[summarized]!.end + 1;
  lines.push(
    `window ${String(windows.length + 1)} (the one you are in now) starts at line ${String(nextStart)} with the \`context.apply_compaction\` record that carries this note — it is already in your context; no need to read it.`,
  );
  return renderPrompt(footerTemplate, {
    wire_path: pointer.journalPath,
    window_lines: lines.map((line) => `  ${line}`).join('\n'),
  }).trimEnd();
}
