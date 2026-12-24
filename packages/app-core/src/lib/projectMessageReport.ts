import type { AppProjectMessageReport } from '../api/types';
import type { ConversationOrigin } from '../conversation/types';

export type WireProjectMessageReport = NonNullable<
  Extract<ConversationOrigin, { kind: 'project_message' }>['report']
>;

export function projectMessageReport(wire: WireProjectMessageReport): AppProjectMessageReport {
  return {
    status: wire.status,
    outcome: wire.outcome,
    ...(wire.reason !== undefined ? { reason: wire.reason } : {}),
    ...(wire.step_index !== undefined ? { stepIndex: wire.step_index } : {}),
    ...(wire.step_count !== undefined ? { stepCount: wire.step_count } : {}),
    ...(wire.branch !== undefined ? { branch: wire.branch } : {}),
  };
}
