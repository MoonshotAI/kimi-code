/**
 * v2 → v1 event translation for the SDK event channel (pure mapping layer).
 *
 * The v2 engine's per-agent `IEventBus` publishes `DomainEvent`s. This module
 * projects their payloads into the v1 protocol shape and restores the
 * `sessionId` / `agentId` stamping: the bus is per-agent, so the engine-side
 * consumer knows both (kap-server's broadcaster stamps them the same way).
 * It also reconciles the two streams' type
 * sets: v2-only types are dropped (the v1 `Event` union is closed), the task
 * lifecycle pair is renamed back to the legacy spelling, and the one
 * v1-visible fact the v2 engine publishes on the process-global
 * `IEventService` (`session.meta.updated`) is unwrapped from its
 * `{type, payload}` envelope.
 */
import type { Event } from '../v1-dto';
import { isLoopEvent, projectPromptContentParts, type BusEvent } from '@moonshot-ai/agent-core-v2';
import type { ProjectedPromptEvent, ProjectedTurnEvent } from '#/v2/legacyTurnProjector';
import { fromCoreToolOutput } from '@moonshot-ai/agent-core-v2/human/message';

/**
 * DomainEvent types the v1 SDK event stream never carries:
 * - v2-internal facts with no v1 protocol counterpart: `context.spliced`,
 *   `task.notified`, `plan.revision`, and the `permission.approval.*` pair
 *   (v1 surfaces approvals through the `requestApproval` callback, never as
 *   events). Raw `core.loop.event` envelopes are projected into v1 turn/step/delta
 *   events by `subscribeLegacyTurnEvents` at the wiring boundary and never cross
 *   as-is.
 * - `prompt.steered`: published on the v2 agent bus, but in v1 it is synthesized
 *   by the daemon services layer onto the global `IEventService` — the
 *   in-process SDK client never sees it. The other `prompt.*` events stay visible: `prompt.queued`
 *   lets hosts reconcile local queues; `prompt.submitted` tells a host the
 *   engine has accepted a prompt, so a cancel requested while the prompt was
 *   still on its way can be sent again; `prompt.aborted` settles a prompt
 *   withdrawn before its turn started. `prompt.completed(blocked|failed)` is
 *   still forwarded for existing hosts; the turn outcome itself, including a
 *   prompt blocked by a hook, arrives on `turn.ended`.
 */
const DROPPED_DOMAIN_EVENT_TYPES: ReadonlySet<string> = new Set([
  'context.spliced',
  'task.notified',
  'plan.revision',
  'permission.approval.requested',
  'permission.approval.resolved',
  'prompt.steered',
]);

/**
 * Type renames needed to reproduce the v1 stream: the v1 core emits task
 * lifecycle facts under the legacy `background.task.*` spelling where v2 uses
 * `task.*`. The payloads are field-identical ports (kap-server fans out both
 * spellings; the v1 SDK client only ever saw the legacy one).
 */
const RENAMED_DOMAIN_EVENT_TYPES: Readonly<Record<string, string>> = {
  'task.started': 'background.task.started',
  'task.terminated': 'background.task.terminated',
};

/**
 * Translate one agent-bus event into the v1 `Event` shape (payload plus the
 * `sessionId` / `agentId` stamping), or `undefined` when the type has no
 * place in the v1 stream (see {@link DROPPED_DOMAIN_EVENT_TYPES}). The cast
 * only bridges the two packages' type declarations after media payloads have
 * been projected back to their public legacy shape.
 */
export function translateDomainEvent(
  event: BusEvent | ProjectedTurnEvent | ProjectedPromptEvent,
  sessionId: string,
  agentId: string,
): Event | undefined {
  if (event.type === 'prompt.completed') {
    const reason = (event as { readonly reason?: string }).reason;
    if (reason !== 'blocked' && reason !== 'failed') return undefined;
  }
  if (DROPPED_DOMAIN_EVENT_TYPES.has(event.type)) return undefined;
  // Raw core loop events are projected at the wiring boundary (never forwarded raw),
  // whereas projected v1 events (`turn.started`, `turn.ended`, `prompt.submitted`) share names.
  if (isLoopEvent(event) && !isProjectedTurnOrPromptEvent(event)) return undefined;
  const type = RENAMED_DOMAIN_EVENT_TYPES[event.type] ?? event.type;
  if (event.type === 'turn.started') {
    const { promptAttachments: _internal, ...publicFields } = event as ProjectedTurnEvent & {
      promptAttachments?: unknown;
    };
    return Object.assign({}, publicFields, { type, sessionId, agentId }) as unknown as Event;
  }
  if (event.type === 'prompt.submitted' || event.type === 'prompt.queued') {
    const content = (event as { readonly content?: Parameters<typeof projectPromptContentParts>[0] }).content;
    return Object.assign({}, event, {
      ...(content === undefined ? {} : { content: projectPromptContentParts(content) }),
      type,
      sessionId,
      agentId,
    }) as unknown as Event;
  }
  if (event.type === 'tool.result') {
    const output = (event as { readonly output?: unknown }).output;
    return Object.assign({}, event, {
      output: fromCoreToolOutput(output),
      type,
      sessionId,
      agentId,
    }) as unknown as Event;
  }
  return Object.assign({}, event, { type, sessionId, agentId }) as unknown as Event;
}

/**
 * Translate one process-global `IEventService` fact (`{type, payload}`
 * envelope) into the v1 `Event` shape. Only `session.meta.updated` crosses:
 * it is the one fact v1 publishes through the session RPC (the prompt
 * metadata path, with the same payload fields nested under `payload`); every
 * other global-bus type is a daemon/WS-edge event the in-process v1 client
 * never saw.
 */
export function translateGlobalEvent(event: BusEvent): Event | undefined {
  const payload = (event as { readonly payload?: unknown }).payload;
  if (event.type !== 'session.meta.updated' || typeof payload !== 'object') {
    return undefined;
  }
  return { type: event.type, ...payload } as unknown as Event;
}

function isProjectedTurnOrPromptEvent(event: BusEvent): boolean {
  if (event.type === 'turn.started') return !('trigger' in event) && !('promptIds' in event);
  if (event.type === 'turn.ended') return 'reason' in event && !('outcome' in event);
  if (event.type === 'prompt.submitted') return 'promptId' in event && !('message' in event);
  return false;
}
