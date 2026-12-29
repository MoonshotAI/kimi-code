import type { WireRecord } from '#/wire/record';
import type { WireLine } from '#/wire/tree/tree';
import { projectTurnUndo } from '#/wire/v1x/undo1x';

import type { SentPrompt } from './undo';

export {
  cutTurnUndo,
  projectTurnUndo,
  wireLinesOf,
  type TurnUndoAnchor,
  type TurnUndoCut,
  type TurnUndoCutResult,
  type TurnUndoProjection,
} from '#/wire/v1x/undo1x';

export function projectSentPrompts(
  records: readonly WireLine[],
  pairedLegacyUndoLines: ReadonlySet<number> = new Set(),
): readonly SentPrompt[] {
  const ended = (record: WireRecord): boolean => record.type === 'turn.ended';
  const sent = projectTurnUndo(records, pairedLegacyUndoLines).anchors.map(({ index, promptId }) => {
    const end = records.slice(index).find(({ record }) => ended(record))?.record;
    const failed = end?.['reason'] === 'failed';
    const message = asRecord(end?.['error'])?.['message'];
    const prompt: SentPrompt = {
      promptId,
      outcome: end === undefined ? 'open' : failed ? 'failed' : 'ended',
      error: failed && typeof message === 'string' ? message : undefined,
    };
    return { index, prompt };
  });
  const started = new Set<unknown>();
  let boundary = 0;
  records.forEach(({ record }, index) => {
    if (record.type === 'context.clear' || record.type === 'context.apply_compaction') boundary = index;
    if (record.type === 'turn.prompt') started.add(record['promptId']);
  });
  records.forEach(({ record }, index) => {
    if (index < boundary || !ended(record) || record['reason'] !== 'blocked') return;
    const promptIds = Array.isArray(record['promptIds']) ? record['promptIds'] as readonly unknown[] : [];
    const promptId = promptIds.find((id): id is string => typeof id === 'string');
    if (promptId === undefined || started.has(promptId)) return;
    sent.push({ index, prompt: { promptId, outcome: 'blocked' } });
  });
  return sent.toSorted((a, b) => a.index - b.index).map(({ prompt }) => prompt);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
