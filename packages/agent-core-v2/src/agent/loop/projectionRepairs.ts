import type { ILogService } from '#/_base/log/log';
import type { IAgentStateService } from '#/agent/state/agentState';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import { defineState } from '#/state/state';
import { summarizeProjectionRepairs, type ProjectionAnomaly } from './projection';

export const contextProjectorLastRepairSignatureKey = defineState<string | null>(
  'contextProjector.lastRepairSignature',
  () => null,
);

export function reportProjectionRepairs(
  states: IAgentStateService,
  log: ILogService,
  telemetry: ITelemetryService,
  anomalies: readonly ProjectionAnomaly[],
): void {
  const notable = anomalies.filter(
    (anomaly) => !(anomaly.kind === 'tool_result_synthesized' && anomaly.trailing),
  );
  if (notable.length === 0) {
    states.set(contextProjectorLastRepairSignatureKey, null);
    return;
  }
  const signature = notable
    .map((anomaly) => ('toolCallId' in anomaly ? `${anomaly.kind}:${anomaly.toolCallId}` : anomaly.kind))
    .toSorted()
    .join('|');
  if (signature === states.get(contextProjectorLastRepairSignatureKey)) return;
  states.set(contextProjectorLastRepairSignatureKey, signature);

  const {
    reordered,
    synthesized,
    droppedOrphan,
    duplicateCallsDropped,
    duplicateResultsDropped,
    leadingDropped,
    assistantsMerged,
    whitespaceDropped,
    vacuousDropped,
  } = summarizeProjectionRepairs(notable);
  const toolCallIds = [
    ...new Set(
      notable.flatMap((anomaly) => ('toolCallId' in anomaly ? [anomaly.toolCallId] : [])),
    ),
  ].slice(0, 5);
  log.warn('repaired the request to keep it wire-valid', {
    reordered,
    synthesized,
    droppedOrphan,
    duplicateCallsDropped,
    duplicateResultsDropped,
    leadingDropped,
    assistantsMerged,
    whitespaceDropped,
    vacuousDropped,
    toolCallIds,
  });
  telemetry.track2('context_projection_repaired', {
    reordered,
    synthesized,
    dropped_orphan: droppedOrphan,
    duplicate_calls_dropped: duplicateCallsDropped,
    duplicate_results_dropped: duplicateResultsDropped,
    leading_dropped: leadingDropped,
    assistants_merged: assistantsMerged,
    whitespace_dropped: whitespaceDropped,
    vacuous_dropped: vacuousDropped,
  });
}
