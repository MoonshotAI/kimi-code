import { renderPrompt } from '#/_base/utils/render-prompt';
import { renderTodoList, type TodoItem } from '#/features/todo/todoItem';
import type { WireLineRange } from '#/wire/record';

import { buildCompactionSummaryText } from './compactionHandoff';
import contextRecoveryTemplate from './context-recovery-footer.md?raw';

export const CONTEXT_RECOVERY_HEADING = '## Context Recovery';

export interface ContextRecoveryPointer {
  readonly journalPath: string;
  readonly windows: readonly WireLineRange[];
}

export interface DecorateCompactionSummaryInput {
  readonly rawSummary: string;
  readonly rawSummaryOutputTokens?: number;
  readonly todos: readonly TodoItem[];
  readonly wireLines?: WireLineRange;
  readonly journalPath?: string;
  readonly previousWireRanges: readonly WireLineRange[];
  readonly estimateText: (text: string) => number;
}

export interface DecoratedCompactionSummary {
  readonly summary: string;
  readonly contextSummary: string;
  readonly summaryOutputTokens?: number;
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
  return renderPrompt(contextRecoveryTemplate, {
    wire_path: pointer.journalPath,
    window_lines: lines.map((line) => `  ${line}`).join('\n'),
  }).trimEnd();
}

export function decorateCompactionSummary(
  input: DecorateCompactionSummaryInput,
): DecoratedCompactionSummary {
  const summary =
    input.todos.length === 0
      ? input.rawSummary
      : `${input.rawSummary.trim()}\n\n${renderTodoList(input.todos, '## TODO List')}`;
  const recoveryFooter =
    input.wireLines !== undefined && input.journalPath !== undefined
      ? renderContextRecoveryPointer({
          journalPath: input.journalPath,
          windows: [...input.previousWireRanges, input.wireLines],
        })
      : undefined;
  const summaryText = buildCompactionSummaryText(summary);
  const contextSummary =
    recoveryFooter === undefined ? summaryText : `${summaryText}\n\n${recoveryFooter}`;
  const summaryOutputTokens =
    input.rawSummaryOutputTokens === undefined
      ? undefined
      : input.rawSummaryOutputTokens +
        (recoveryFooter === undefined ? 0 : input.estimateText(recoveryFooter));
  return {
    summary,
    contextSummary,
    summaryOutputTokens,
  };
}
