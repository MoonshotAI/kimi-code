import type { ContentPart, UserMessage } from '@moonshot-ai/core/llm/message';
import { stripBundledSkillBlocks, USER_PROMPT_ORIGIN } from '@moonshot-ai/core/llm/origin';
import type { LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';

import type {
  IAgentLoopService,
  PromptOrigin,
  UserPromptOrigin,
} from '@moonshot-ai/agent-core-v2';

export type PromptAdmissionLoop = Pick<IAgentLoopService, 'snapshot' | 'loop' | 'promptSnapshot'>;

export interface PromptAdmissionFacts {
  readonly promptId: string;
  readonly userMessageId: string;
  readonly createdAt: string;
  readonly origin: PromptOrigin;
  readonly clientMetadata?: UserPromptOrigin['clientMetadata'];
  readonly content: readonly ContentPart[];
  readonly status: 'running' | 'queued';
  readonly queueLength: number;
}

export function promptAdmissionFacts(
  event: Extract<LoopEmitted, { type: 'prompt.submitted' | 'prompt.notified' }>,
  loop?: PromptAdmissionLoop,
): PromptAdmissionFacts | undefined {
  const promptId = event.message.attributes?.promptId;
  if (promptId === undefined) return undefined;
  const snapshot = loop?.promptSnapshot(promptId);
  const message = snapshot?.message ?? event.message;
  const origin = (message.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  const createdAt = snapshot?.createdAt || message.attributes?.createdAt || new Date().toISOString();
  const queued = loop !== undefined && isQueuedAdmission(loop, event, promptId);
  const queueLength = queued && loop !== undefined
    ? event.type === 'prompt.notified'
      ? loop.snapshot().queue.length + 1
      : Math.max(1, loop.snapshot().queue.length)
    : 0;
  return {
    promptId,
    userMessageId: snapshot?.userMessageId ?? message.attributes?.userMessageId ?? promptId,
    createdAt,
    origin,
    ...(origin.kind === 'user' && origin.clientMetadata !== undefined ? { clientMetadata: origin.clientMetadata } : {}),
    content: stripBundledSkillBlocks({ content: message.content, origin }),
    status: queued ? 'queued' : 'running',
    queueLength,
  };
}

function isQueuedAdmission(
  loop: PromptAdmissionLoop,
  event: Extract<LoopEmitted, { type: 'prompt.submitted' | 'prompt.notified' }>,
  promptId: string,
): boolean {
  const inbox = loop.loop?.state.inbox;
  if (inbox === undefined) return false;
  if (event.type === 'prompt.submitted') {
    return inbox.normal.some((entry) => entry.attributes?.promptId === promptId);
  }
  if (event.message.attributes?.promptOnly === true) return false;
  return inbox.notify.some((entry) => entry.attributes?.promptId === promptId);
}

export function promptTerminalStateOf(outcome: TurnOutcome): 'completed' | 'failed' | 'blocked' | 'cancelled' {
  if (outcome.type === 'aborted') return 'cancelled';
  if (outcome.type === 'failed') return 'failed';
  if (outcome.type === 'blocked') return outcome.cause.reason === 'blocked' ? 'blocked' : 'failed';
  return 'completed';
}

interface StampedPromptBase {
  readonly time: number;
  readonly agentId: string;
  readonly promptId: string;
}

export type ProjectedPromptLifecycleEvent =
  | (StampedPromptBase & {
      readonly type: 'prompt.submitted';
      readonly userMessageId: string;
      readonly status: 'running' | 'queued';
      readonly content: readonly ContentPart[];
      readonly origin: PromptOrigin;
      readonly createdAt: string;
      readonly clientMetadata?: UserPromptOrigin['clientMetadata'];
    })
  | (StampedPromptBase & {
      readonly type: 'prompt.queued';
      readonly content: readonly ContentPart[];
      readonly queueLength: number;
      readonly clientMetadata?: UserPromptOrigin['clientMetadata'];
    })
  | {
      readonly type: 'prompt.steered';
      readonly time: number;
      readonly agentId: string;
      readonly activePromptId?: string;
      readonly promptIds: readonly string[];
      readonly content: readonly ContentPart[];
      readonly steeredAt: string;
      readonly messageId?: string;
    }
  | (StampedPromptBase & {
      readonly type: 'prompt.completed';
      readonly finishedAt: string;
      readonly reason: 'completed' | 'failed' | 'blocked';
    })
  | (StampedPromptBase & {
      readonly type: 'prompt.aborted';
      readonly abortedAt: string;
    });

export interface PromptLifecycleProjector {
  observe(event: LoopEmitted, time?: number): void;
  seed(time?: number): void;
  flush(): void;
  dispose(): void;
}

export function createPromptLifecycleProjector(options: {
  readonly agentId: string;
  readonly loop?: PromptAdmissionLoop;
  readonly includeCompleted?: boolean;
  readonly onEvent: (event: ProjectedPromptLifecycleEvent) => void;
}): PromptLifecycleProjector {
  const { agentId, loop, onEvent } = options;
  const includeCompleted = options.includeCompleted !== false;
  const seenSubmittedIds = new Set<string>();
  const seenSteeredIds = new Set<string>();
  const settledPromptIds = new Set<string>();
  const announcedTurnIds = new Set<number>();
  let pendingTerminals: ProjectedPromptLifecycleEvent[] = [];
  let terminalFlushScheduled = false;
  let disposed = false;

  const flushTerminals = (): void => {
    terminalFlushScheduled = false;
    if (disposed || pendingTerminals.length === 0) return;
    const batch = pendingTerminals;
    pendingTerminals = [];
    for (const event of batch) onEvent(event);
  };

  const scheduleTerminal = (event: ProjectedPromptLifecycleEvent): void => {
    if (disposed) return;
    pendingTerminals.push(event);
    if (terminalFlushScheduled) return;
    terminalFlushScheduled = true;
    queueMicrotask(flushTerminals);
  };

  const isTerminalSnapshot = (promptId: string): boolean => {
    const state = loop?.promptSnapshot(promptId)?.state;
    return state === 'completed' || state === 'failed' || state === 'blocked' || state === 'cancelled';
  };

  const emitAdmission = (
    event: Extract<LoopEmitted, { type: 'prompt.submitted' | 'prompt.notified' }>,
    time: number,
    forceRunning = false,
  ): void => {
    const promptId = event.message.attributes?.promptId;
    if (promptId === undefined || settledPromptIds.has(promptId) || seenSubmittedIds.has(promptId)) return;
    if (isTerminalSnapshot(promptId)) {
      settledPromptIds.add(promptId);
      return;
    }
    const facts = forceRunning ? undefined : promptAdmissionFacts(event, loop);
    const status = forceRunning ? 'running' : facts?.status ?? 'running';
    const origin = facts?.origin ?? (event.message.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
    const content = facts?.content ?? stripBundledSkillBlocks({ content: event.message.content, origin });
    const clientMetadata = facts?.clientMetadata
      ?? (origin.kind === 'user' ? origin.clientMetadata : undefined);
    seenSubmittedIds.add(promptId);
    onEvent({
      type: 'prompt.submitted',
      time,
      agentId,
      promptId,
      userMessageId: facts?.userMessageId ?? event.message.attributes?.userMessageId ?? promptId,
      status,
      content,
      origin,
      createdAt: facts?.createdAt ?? event.message.attributes?.createdAt ?? new Date(time).toISOString(),
      ...(clientMetadata !== undefined ? { clientMetadata } : {}),
    });
    if (facts !== undefined && facts.status === 'queued') {
      onEvent({
        type: 'prompt.queued',
        time,
        agentId,
        promptId,
        content: facts.content,
        queueLength: facts.queueLength,
        ...(clientMetadata !== undefined ? { clientMetadata } : {}),
      });
    }
  };

  const emitSteered = (
    promptId: string,
    message: UserMessage | undefined,
    activePromptId: string | undefined,
    time: number,
  ): void => {
    if (settledPromptIds.has(promptId) || seenSteeredIds.has(promptId)) return;
    if (isTerminalSnapshot(promptId)) return;
    seenSteeredIds.add(promptId);
    const snapshot = loop?.promptSnapshot(promptId);
    const resolved = snapshot?.message ?? message;
    const origin = (resolved?.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
    onEvent({
      type: 'prompt.steered',
      time,
      agentId,
      ...(activePromptId === undefined ? {} : { activePromptId }),
      promptIds: [promptId],
      messageId: promptId,
      content: resolved === undefined ? [] : stripBundledSkillBlocks({ content: resolved.content, origin }),
      steeredAt: new Date(time).toISOString(),
    });
  };

  const emitTerminal = (
    promptId: string,
    state: 'completed' | 'failed' | 'blocked' | 'cancelled',
    time: number,
    defer: boolean,
  ): void => {
    if (settledPromptIds.has(promptId)) return;
    settledPromptIds.add(promptId);
    if (state === 'completed' && !includeCompleted) return;
    const stamp = new Date(time).toISOString();
    const event: ProjectedPromptLifecycleEvent = state === 'cancelled'
      ? { type: 'prompt.aborted', time, agentId, promptId, abortedAt: stamp }
      : { type: 'prompt.completed', time, agentId, promptId, finishedAt: stamp, reason: state };
    if (defer) {
      scheduleTerminal(event);
    } else {
      flushTerminals();
      if (!disposed) onEvent(event);
    }
  };

  const isAnnouncedLiveTurn = (turnId: number): boolean =>
    announcedTurnIds.has(turnId) || loop?.snapshot().activeTurnId === turnId;

  return {
    observe(event: LoopEmitted, time = Date.now()): void {
      if (disposed) return;
      if (event.type === 'turn.started' || event.type === 'turn.resumed') {
        announcedTurnIds.add(event.turnId);
        return;
      }
      if (event.type === 'turn.ended') {
        announcedTurnIds.delete(event.turnId);
        const state = promptTerminalStateOf(event.outcome);
        for (const promptId of event.promptIds ?? []) emitTerminal(promptId, state, time, true);
        return;
      }
      if (event.type === 'prompt.submitted' || event.type === 'prompt.notified') {
        emitAdmission(event, time);
        if (event.type === 'prompt.notified' && event.message.attributes?.promptOnly !== true) {
          const promptId = event.message.attributes?.promptId;
          const live = loop?.loop?.state.turn;
          if (promptId !== undefined && live !== undefined && isAnnouncedLiveTurn(live.id)) {
            emitSteered(promptId, event.message, live.headPromptId, time);
          }
        }
        return;
      }
      if (event.type === 'prompt.steered') {
        const live = loop?.loop?.state.turn;
        const activePromptId = live !== undefined
          && (event.activeTurnId === undefined || live.id === event.activeTurnId)
          && isAnnouncedLiveTurn(live.id)
          ? live.headPromptId
          : undefined;
        for (const promptId of event.promptIds) {
          const message = event.messages?.find((entry) => entry.attributes?.promptId === promptId)
            ?? loop?.promptSnapshot(promptId)?.message;
          emitSteered(promptId, message, activePromptId, time);
        }
        return;
      }
      if (event.type === 'prompt.canceled' && event.canceled) {
        emitTerminal(event.promptId, 'cancelled', time, false);
      }
    },
    seed(time = Date.now()): void {
      if (disposed) return;
      const inbox = loop?.loop?.state.inbox;
      if (inbox === undefined) return;
      for (const entry of [...inbox.normal, ...inbox.notify]) {
        if (entry.attributes?.promptId !== undefined) {
          emitAdmission({ type: 'prompt.submitted', message: entry }, time, true);
        }
      }
    },
    flush: flushTerminals,
    dispose() {
      disposed = true;
      pendingTerminals = [];
    },
  };
}
