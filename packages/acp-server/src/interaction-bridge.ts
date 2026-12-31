import type { RequestPermissionResponse } from '@agentclientprotocol/sdk';
import {
  MAIN_AGENT_ID,
  type Interaction,
  type QuestionAnswers,
  type QuestionItem,
  type QuestionRequest,
  type SessionApprovalRequest as ApprovalRequest,
  type SessionApprovalResult as ApprovalResult,
} from '@moonshot-ai/agent-core-v2';
import type { IDisposable, SessionHandle } from '@moonshot-ai/klient';

import type { AcpClient } from './acp-client';

import {
  approvalRequestToPermissionOptions,
  attachSelectedLabel,
  buildPermissionToolCallUpdate,
  permissionResponseToApprovalResponse,
} from './approval';
import { acpToolCallId } from './events-map';
import { log } from './log';
import {
  elicitationResponseToQuestionAnswers,
  outcomeToQuestionAnswer,
  questionItemToPermissionOptions,
  questionRequestToElicitationParams,
} from './question';

export class AcpInteractionBridge {
  private readonly inFlight = new Set<string>();
  private readonly queued = new Set<string>();
  private readonly forms = new Map<string, AbortController>();
  private readonly approvals = new Map<string, AbortController>();
  private readonly subscription: IDisposable;
  private readonly resolutions: IDisposable;
  private disposed = false;

  constructor(
    private readonly conn: AcpClient,
    private readonly session: SessionHandle,
    private readonly sessionId: string,
    private readonly elicitationForm = false,
    private readonly schedule: (dispatch: () => void) => void = (dispatch) => {
      dispatch();
    },
    private readonly cardOf: (turnId: number, toolCallId: string) => { readonly callId: string; readonly args?: unknown } = (_turnId, callId) => ({ callId }),
    private readonly followSubagentCall: (agentId: string, turnId: number, toolCallId: string, cardId: string) => void = () => {},
  ) {
    this.subscription = session.events.on('interactions.changed', (pending) => {
      this.withdrawResolved(pending);
      this.onPendingChanged(pending);
    });
    this.resolutions = session.events.on('interactions.resolved', ({ id, response }) => {
      if (isApprovalDecision(response)) this.approvals.get(id)?.abort();
    });
    void this.session.interactions.list().then(
      (pending) => {
        this.onPendingChanged(pending);
      },
      (error: unknown) => {
        log.warn('acp: initial interaction sweep failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.subscription.dispose();
    this.resolutions.dispose();
    this.inFlight.clear();
    this.queued.clear();
    for (const approval of this.approvals.values()) approval.abort();
    this.approvals.clear();
  }

  private withdrawResolved(pending: readonly Interaction[]): void {
    const stillPending = new Set(pending.map((interaction) => interaction.id));
    for (const id of this.queued) {
      if (!stillPending.has(id)) this.queued.delete(id);
    }
    for (const [id, form] of this.forms) {
      if (!stillPending.has(id)) form.abort();
    }
  }

  private onPendingChanged(pending: readonly Interaction[]): void {
    if (this.disposed) return;
    for (const interaction of pending) {
      if (this.inFlight.has(interaction.id)) continue;
      if (interaction.kind !== 'approval' && interaction.kind !== 'question') continue;
      this.inFlight.add(interaction.id);
      this.queued.add(interaction.id);
      this.schedule(() => {
        if (this.queued.delete(interaction.id)) void this.dispatch(interaction);
      });
    }
  }

  private async dispatch(interaction: Interaction): Promise<void> {
    const respond = (response: unknown): Promise<void> =>
      this.session.interactions.respond(interaction.id, response);
    try {
      if (interaction.kind === 'approval') {
        const withdrawn = new AbortController();
        this.approvals.set(interaction.id, withdrawn);
        const response = await this.handleApproval(interaction.payload as ApprovalRequest, withdrawn.signal);
        this.approvals.delete(interaction.id);
        if (!withdrawn.signal.aborted) await respond(response);
        return;
      }
      if (interaction.kind === 'question') {
        const form = new AbortController();
        this.forms.set(interaction.id, form);
        const result = await this.handleQuestion(interaction.payload as QuestionRequest, form.signal);
        if (result !== 'taken over') await respond(result);
      }
    } catch (error) {
      log.warn('acp: interaction bridge dispatch failed', {
        sessionId: this.sessionId,
        interactionId: interaction.id,
        kind: interaction.kind,
        error: error instanceof Error ? error.message : String(error),
      });
      const fallback: unknown =
        interaction.kind === 'approval'
          ? ({ decision: 'error', error: 'request_failed' } satisfies ApprovalResult)
          : null;
      await respond(fallback).catch((respondError: unknown) => {
        log.warn('acp: interaction bridge fallback respond failed', {
          sessionId: this.sessionId,
          interactionId: interaction.id,
          error: respondError instanceof Error ? respondError.message : String(respondError),
        });
      });
    } finally {
      this.forms.delete(interaction.id);
      this.approvals.delete(interaction.id);
    }
  }

  private async handleApproval(req: ApprovalRequest, withdrawn: AbortSignal): Promise<ApprovalResult> {
    const { agentId } = req;
    const ofMainAgent = agentId === undefined || agentId === MAIN_AGENT_ID;
    const card = ofMainAgent && req.turnId !== undefined && req.toolCallId !== undefined ? this.cardOf(req.turnId, req.toolCallId) : undefined;
    const toolCall = buildPermissionToolCallUpdate(
      card === undefined ? req : { ...req, toolCallId: card.callId },
      ofMainAgent ? undefined : await this.subagentName(agentId),
      card?.args,
    );
    if (!ofMainAgent && req.turnId !== undefined && req.toolCallId !== undefined) {
      this.followSubagentCall(agentId, req.turnId, req.toolCallId, toolCall.toolCallId);
    }
    if (withdrawn.aborted) return { decision: 'cancelled' };
    const options = approvalRequestToPermissionOptions(req);
    try {
      const response = await raceWithdrawal(
        this.conn.requestPermission({
          sessionId: this.sessionId,
          options: [...options],
          toolCall,
        }, withdrawn),
        withdrawn,
      );
      if (response === undefined) return { decision: 'cancelled' };
      const result = permissionResponseToApprovalResponse(req, response);
      if (result.decision === 'error') {
        log.warn('acp: unrecognized approval option', {
          sessionId: this.sessionId,
          toolCallId: req.toolCallId,
          toolName: req.toolName,
        });
        return result;
      }
      return attachSelectedLabel(response, result, options);
    } catch (error) {
      if (!withdrawn.aborted) {
        log.warn('acp: approval request failed', {
          sessionId: this.sessionId,
          toolCallId: req.toolCallId,
          toolName: req.toolName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return { decision: 'error', error: 'request_failed' };
    }
  }

  private async subagentName(agentId: string): Promise<string> {
    try {
      const tasks = await this.session.agent(MAIN_AGENT_ID).getTasks({ activeOnly: true });
      const task = tasks.find((candidate) => candidate.kind === 'agent' && candidate.agentId === agentId);
      const description = task?.description.replaceAll(/\s+/g, ' ').trim();
      return description === undefined || description === '' ? agentId : description;
    } catch (error) {
      log.warn('acp: could not look up the sub agent that asks for approval', {
        sessionId: this.sessionId,
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return agentId;
    }
  }

  private async handleQuestion(req: QuestionRequest, withdrawn: AbortSignal): Promise<QuestionAnswers | null | 'taken over'> {
    const questions = req.questions;
    if (questions.length === 0) {
      log.warn('acp: handleQuestion received empty questions array', {
        sessionId: this.sessionId,
      });
      return null;
    }
    const rawToolCallId = req.toolCallId ?? 'ask-user';
    const toolCallId =
      req.turnId !== undefined ? acpToolCallId(req.turnId, this.cardOf(req.turnId, rawToolCallId).callId) : rawToolCallId;
    if (this.elicitationForm) {
      try {
        const response = await this.conn.createElicitation(
          questionRequestToElicitationParams(questions, this.sessionId, toolCallId),
          withdrawn,
        );
        return elicitationResponseToQuestionAnswers(questions, response);
      } catch (error) {
        if (withdrawn.aborted) return null;
        log.warn('acp: elicitation/create failed; falling back to request_permission', {
          sessionId: this.sessionId,
          toolCallId: req.toolCallId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const answers: QuestionAnswers = {};
    for (const [index, question] of questions.entries()) {
      if (withdrawn.aborted) return null;
      const response = await this.askWithoutForm(question, toolCallId, questions.length === 1 ? '' : `(${index + 1}/${questions.length}) `);
      const ended = response === undefined || response.outcome.outcome === 'cancelled';
      if (this.disposed && (ended || index < questions.length - 1)) return 'taken over';
      if (ended) return null;
      Object.assign(answers, outcomeToQuestionAnswer(question, response));
    }
    return Object.keys(answers).length > 0 ? answers : null;
  }

  private async askWithoutForm(question: QuestionItem, toolCallId: string, progress: string): Promise<RequestPermissionResponse | undefined> {
    try {
      return await this.conn.requestPermission({
        sessionId: this.sessionId,
        options: [...questionItemToPermissionOptions(question, 0)],
        toolCall: {
          toolCallId,
          title: 'AskUserQuestion',
          content: [{ type: 'content', content: { type: 'text', text: `${progress}${question.question}` } }],
        },
      });
    } catch (error) {
      log.warn('acp: requestPermission (question) failed; no further question is asked', {
        sessionId: this.sessionId,
        toolCallId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}

function isApprovalDecision(response: unknown): boolean {
  return typeof response === 'object' && response !== null && 'decision' in response;
}

// The ACP SDK leaves a cancelled request pending until the editor replies; give up waiting on abort.
function raceWithdrawal<T>(request: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort);
      resolve(undefined);
    };
    void request.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}
