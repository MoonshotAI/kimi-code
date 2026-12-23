import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { ApprovalDecision, ApprovalRequest } from '#/features/interaction/approval';
import type { QuestionAnswers, QuestionRequest } from '#/features/interaction/question';
import { interactions } from '#/human/interaction/facade';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  type Interaction,
} from '#/human/interaction/interaction';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { Error2, ErrorCodes } from '#/errors';

import { ISessionMessagingService } from './sessionMessaging';
import { ISessionProjectService } from './projectSession';
import { ISessionThreadsService } from './sessionThreads';

export interface ResolveThreadInteractionInput {
  readonly interactionId: string;
  readonly answers?: QuestionAnswers;
  readonly decision?: ApprovalDecision;
  readonly feedback?: string;
}

export interface ResolveThreadInteractionResult {
  readonly resolved: boolean;
  readonly alreadyResolved: boolean;
  readonly interactionId: string;
  readonly threadId?: string;
  readonly kind?: 'question' | 'approval';
  readonly message: string;
}

export interface ISessionInteractionBridge {
  readonly _serviceBrand: undefined;

  pendingForThread(threadId: string): readonly Interaction[];
  pendingThreadInteractions(): readonly Interaction[];
  resolveInteraction(input: ResolveThreadInteractionInput): Promise<ResolveThreadInteractionResult>;
}

export const ISessionInteractionBridge: ServiceIdentifier<ISessionInteractionBridge> =
  createDecorator<ISessionInteractionBridge>('sessionInteractionBridge');

export class SessionInteractionBridge extends Disposable implements ISessionInteractionBridge {
  declare readonly _serviceBrand: undefined;

  private readonly forwardedIds = new Set<string>();
  private readonly trackedThreadByInteraction = new Map<string, string>();
  private mainModeSubscription: IDisposable | undefined;

  constructor(
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @ISessionMessagingService private readonly messaging: ISessionMessagingService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    const unsubPending = interactions.onDidChangePending(() => {
      void this.reconcilePendingInteractions();
    });
    const unsubResolve = interactions.onDidResolve((resolution) => {
      void this.handleInteractionResolved(resolution.id);
    });
    this._register({
      dispose: () => {
        unsubPending();
        unsubResolve();
        this.mainModeSubscription?.dispose();
        this.mainModeSubscription = undefined;
        this.forwardedIds.clear();
        this.trackedThreadByInteraction.clear();
      },
    });
    this._register(
      this.agentLifecycle.onDidCreateScope((event) => {
        if (event.context.agentId === MAIN_AGENT_ID) {
          this.attachMainPermissionListener();
        }
      }),
    );
    this._register(
      this.sessionProject.onDidChangeProjectBinding(() => {
        this.attachMainPermissionListener();
      }),
    );
    this.attachMainPermissionListener();
  }

  pendingForThread(threadId: string): readonly Interaction[] {
    return interactions.findAll({
      resolved: false,
      tags: {
        [INTERACTION_TAG_SESSION_ID]: this.sessionCtx.sessionId,
        [INTERACTION_TAG_AGENT_ID]: threadId,
      },
    }).filter((item) => item.kind === 'question' || item.kind === 'approval');
  }

  pendingThreadInteractions(): readonly Interaction[] {
    return interactions.findAll({
      resolved: false,
      tags: { [INTERACTION_TAG_SESSION_ID]: this.sessionCtx.sessionId },
    }).filter((item) => {
      if (item.kind !== 'question' && item.kind !== 'approval') return false;
      const agentId = item.tags[INTERACTION_TAG_AGENT_ID];
      return typeof agentId === 'string' && agentId !== MAIN_AGENT_ID && this.threads.hasThread(agentId);
    });
  }

  async resolveInteraction(
    input: ResolveThreadInteractionInput,
  ): Promise<ResolveThreadInteractionResult> {
    const id = input.interactionId.trim();
    if (id.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'interaction_id must not be empty');
    }

    const pending = interactions.findOne({
      id,
      resolved: false,
      tags: { [INTERACTION_TAG_SESSION_ID]: this.sessionCtx.sessionId },
    });
    if (pending === undefined) {
      const existing = interactions.findOne({
        id,
        tags: { [INTERACTION_TAG_SESSION_ID]: this.sessionCtx.sessionId },
      });
      if (existing !== undefined) {
        return {
          resolved: false,
          alreadyResolved: true,
          interactionId: id,
          message: 'Interaction was already resolved (likely by the user). No further action needed.',
        };
      }
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `Pending thread interaction "${id}" was not found in this session`,
      );
    }

    const agentId = pending.tags[INTERACTION_TAG_AGENT_ID];
    if (typeof agentId !== 'string' || agentId === MAIN_AGENT_ID || !this.threads.hasThread(agentId)) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `Interaction "${id}" does not belong to a Project Thread`,
      );
    }

    if (pending.kind === 'question') {
      if (input.answers === undefined || Object.keys(input.answers).length === 0) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          'answers object is required to resolve a thread question interaction',
        );
      }
      const ok = interactions.respond(id, { answers: input.answers });
      return {
        resolved: ok,
        alreadyResolved: !ok,
        interactionId: id,
        threadId: agentId,
        kind: 'question',
        message: ok
          ? `Answered question for thread "${agentId}".`
          : 'Interaction was already resolved before your response arrived.',
      };
    }

    if (pending.kind === 'approval') {
      if (input.decision !== 'approved' && input.decision !== 'rejected') {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          'decision ("approved" or "rejected") is required to resolve a thread approval interaction',
        );
      }
      const ok = interactions.respond(id, {
        decision: input.decision,
        ...(input.feedback !== undefined && input.feedback.trim().length > 0
          ? { feedback: input.feedback.trim() }
          : {}),
      });
      return {
        resolved: ok,
        alreadyResolved: !ok,
        interactionId: id,
        threadId: agentId,
        kind: 'approval',
        message: ok
          ? `Recorded approval decision "${input.decision}" for thread "${agentId}".`
          : 'Interaction was already resolved before your decision arrived.',
      };
    }

    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Interaction "${id}" of kind "${pending.kind}" cannot be resolved by ResolveThreadInteraction`,
    );
  }

  private attachMainPermissionListener(): void {
    this.mainModeSubscription?.dispose();
    this.mainModeSubscription = undefined;
    if (this.sessionProject.projectId === undefined) return;
    const mainHandle = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (mainHandle === undefined) return;
    const permMode = mainHandle.accessor.get(IAgentPermissionModeService);
    this.mainModeSubscription = permMode.onDidChangeMode((event) => {
      if (event.mode === 'auto') {
        void this.reconcilePendingInteractions();
      }
    });
  }

  private coordinatorMode(): 'manual' | 'yolo' | 'auto' {
    const mainHandle = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (mainHandle === undefined) return 'yolo';
    return mainHandle.accessor.get(IAgentPermissionModeService).mode;
  }

  private async reconcilePendingInteractions(): Promise<void> {
    if (this.sessionProject.projectId === undefined) return;
    const pending = this.pendingThreadInteractions();
    const mode = this.coordinatorMode();

    for (const item of pending) {
      const threadId = item.tags[INTERACTION_TAG_AGENT_ID] as string;
      const thread = this.threads.getSync(threadId);
      if (thread === undefined) continue;

      this.trackedThreadByInteraction.set(item.id, threadId);
      const statusNote = summarizeInteractionNote(item);
      if (thread.status !== 'waiting_on_you' || thread.statusNote !== statusNote) {
        await this.threads.updateStatus(threadId, 'waiting_on_you', { statusNote }).catch(() => undefined);
      }

      if (mode === 'auto' && !this.forwardedIds.has(item.id)) {
        this.forwardedIds.add(item.id);
        await this.forwardToCoordinator(threadId, thread.title, item);
      }
    }
  }

  private async forwardToCoordinator(
    threadId: string,
    threadTitle: string,
    interaction: Interaction,
  ): Promise<void> {
    const content = formatForwardedInteractionPrompt(threadId, threadTitle, interaction);
    const summary =
      interaction.kind === 'question'
        ? `Question awaiting auto decision (${threadTitle})`
        : `Approval awaiting auto review (${threadTitle})`;
    try {
      await this.messaging.sendMessage({
        fromAgentId: threadId,
        to: 'coordinator',
        summary,
        content,
        delivery: 'turn',
        isSystemFallback: true,
      });
    } catch (error) {
      this.forwardedIds.delete(interaction.id);
      this.log.warn('failed to forward thread interaction to coordinator', {
        sessionId: this.sessionCtx.sessionId,
        threadId,
        interactionId: interaction.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleInteractionResolved(interactionId: string): Promise<void> {
    this.forwardedIds.delete(interactionId);
    const threadId = this.trackedThreadByInteraction.get(interactionId);
    if (threadId === undefined) return;
    this.trackedThreadByInteraction.delete(interactionId);

    if (this.pendingForThread(threadId).length > 0) return;
    const thread = this.threads.getSync(threadId);
    if (thread === undefined || thread.status !== 'waiting_on_you') return;

    const handle = this.agentLifecycle.handleOf(threadId);
    const isRunning = handle?.accessor.get(IAgentLoopService).snapshot().state === 'running';
    await this.threads
      .updateStatus(threadId, isRunning ? 'working' : 'idle', { statusNote: null })
      .catch(() => undefined);
  }
}

function summarizeInteractionNote(interaction: Interaction): string {
  if (interaction.kind === 'question') {
    const payload = interaction.payload as QuestionRequest | undefined;
    const first = payload?.questions?.[0]?.question?.trim();
    return first && first.length > 0 ? first : 'Waiting for answer';
  }
  const payload = interaction.payload as ApprovalRequest | undefined;
  const action = payload?.action?.trim() ?? payload?.toolName?.trim();
  return action && action.length > 0 ? action : 'Waiting for approval';
}

function formatForwardedInteractionPrompt(
  threadId: string,
  threadTitle: string,
  interaction: Interaction,
): string {
  const lines: string[] = [
    `Thread "${threadTitle}" (${threadId}) has a pending ${interaction.kind} that requires your decision because you are in auto mode.`,
    `interaction_id: ${interaction.id}`,
    '',
  ];
  if (interaction.kind === 'question') {
    const payload = interaction.payload as QuestionRequest;
    for (const q of payload.questions) {
      lines.push(`Question: ${q.question}`);
      if (q.multiSelect === true) lines.push('(multi-select allowed)');
      for (const option of q.options) {
        const rec = option.recommended === true ? ' [Recommended]' : '';
        const desc = option.description ? ` — ${option.description}` : '';
        lines.push(`- ${option.label}${rec}${desc}`);
      }
      lines.push('');
    }
    lines.push(
      `Evaluate this against the project instructions and memory, then call ResolveThreadInteraction({ interaction_id: "${interaction.id}", answers: { "<question>": "<selected label or custom answer>" } }).`,
    );
  } else {
    const payload = interaction.payload as ApprovalRequest;
    lines.push(`Tool: ${payload.toolName}`);
    lines.push(`Action: ${payload.action}`);
    if (payload.display !== undefined) {
      lines.push(`Details: ${JSON.stringify(payload.display)}`);
    }
    lines.push(
      '',
      `Review the risk carefully. Call ResolveThreadInteraction({ interaction_id: "${interaction.id}", decision: "approved" }) if safe and aligned with the project, or decision: "rejected" with clear feedback otherwise.`,
    );
  }
  return lines.join('\n');
}
