import { createDecorator } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { ILogService } from '#/_base/log/log';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentLoopService } from '#/agent/loop/loop';
import { historyFromContext } from '#/agent/loop/history';
import { runOperationRequest } from '#/agent/loop/operationRequest';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { createUserMessage, extractText, type Message } from '@moonshot-ai/core/llm/message';
import { LifecycleScope } from '#/app/scopes';
import type { GoalSnapshot } from '#/features/goal/types';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionSubagentService } from '#/session/subagent/subagent';

import { JUDGE_SYSTEM_PROMPT, buildJudgeUserPrompt } from './judgePrompt';

const RETRY_SYSTEM_PROMPT = `You are a judge. Return ONLY a JSON object with fields "ok" (boolean) and "reason" (string). No other text.`;

export interface JudgeVerdict {
  readonly ok: boolean;
  readonly impossible?: boolean;
  readonly reason: string;
}

export interface IAgentGoalJudgeService {
  readonly _serviceBrand: undefined;
  evaluate(goal: GoalSnapshot, signal?: AbortSignal): Promise<JudgeVerdict>;
}

export const IAgentGoalJudgeService =
  createDecorator<IAgentGoalJudgeService>('agentGoalJudgeService');

export class AgentGoalJudgeService extends Disposable implements IAgentGoalJudgeService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentLoopService private readonly loopService: IAgentLoopService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ILogService private readonly log: ILogService,
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {
    super();
  }

  async evaluate(goal: GoalSnapshot, signal?: AbortSignal): Promise<JudgeVerdict> {
    if (this.scopeContext.agentId !== 'main') {
      return { ok: true, reason: 'Judge skipped: not main agent.' };
    }

    const subagentVerdict = await this.evaluateViaSubagent(goal, signal);
    if (subagentVerdict !== undefined) {
      return subagentVerdict;
    }

    return this.evaluateFromTranscript(goal, signal);
  }

  private async evaluateViaSubagent(
    goal: GoalSnapshot,
    _signal?: AbortSignal,
  ): Promise<JudgeVerdict | undefined> {
    this.log.debug('goal.judge.subagent.start', { goalId: goal.goalId });
    this.log.debug('goal.judge.subagent.skipped', {
      goalId: goal.goalId,
      reason: 'subagent-by-profile not yet wired in fork',
    });
    return undefined;
  }

  private async evaluateFromTranscript(
    goal: GoalSnapshot,
    signal?: AbortSignal,
  ): Promise<JudgeVerdict> {
    const history = historyFromContext(this.context.get());
    const judgeUser = buildJudgeUserPrompt(goal.objective, goal.completionCriterion);
    const messages: Message[] = [...history, createUserMessage(judgeUser)];

    const modelContext = this.profile.resolveModelContext();
    const maxOutputSize = Math.min(modelContext.maxOutputSize ?? 4096, 4096);

    this.log.debug('goal.judge.transcript.start', {
      goalId: goal.goalId,
      messageCount: messages.length,
    });

    let finish: Awaited<ReturnType<typeof runOperationRequest>>;
    try {
      finish = await runOperationRequest(
        this.loopService.requester,
        {
          messages,
          profile: { systemPrompt: JUDGE_SYSTEM_PROMPT, tools: [] },
          maxOutputTokens: this.loopService.resolveMaxOutputTokens(maxOutputSize),
          attributes: { kind: 'goal_judge' },
        },
        { signal },
      );
    } catch (error) {
      this.log.warn('goal.judge.transcript.error', {
        goalId: goal.goalId,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        reason:
          'The judge could not evaluate the goal because its request failed; continue working toward the condition.',
      };
    }

    const responseText = extractText(finish.message).trim();
    const verdict = parseVerdict(responseText);

    if (verdict !== undefined) {
      this.log.debug('goal.judge.transcript.result', {
        goalId: goal.goalId,
        ok: verdict.ok,
        reason: verdict.reason.slice(0, 200),
      });
      return verdict;
    }

    this.log.warn('goal.judge.transcript.parseFailed', {
      goalId: goal.goalId,
      responsePreview: responseText.slice(0, 200),
    });

    let retryFinish: Awaited<ReturnType<typeof runOperationRequest>>;
    try {
      const retryUserPrompt =
        `The goal objective is: ${goal.objective}\n` +
        (goal.completionCriterion ? `Completion criterion: ${goal.completionCriterion}\n` : '') +
        'Based on the conversation transcript above, is this goal complete? Return ONLY {"ok": true/false, "reason": "..."}';
      retryFinish = await runOperationRequest(
        this.loopService.requester,
        {
          messages: [...history, createUserMessage(retryUserPrompt)],
          profile: { systemPrompt: RETRY_SYSTEM_PROMPT, tools: [] },
          maxOutputTokens: this.loopService.resolveMaxOutputTokens(512),
          attributes: { kind: 'goal_judge_retry' },
        },
        { signal },
      );
    } catch (error) {
      this.log.warn('goal.judge.transcript.retryFailed', {
        goalId: goal.goalId,
        error: toErrorMessage(error),
      });
      return {
        ok: false,
        reason:
          'The judge could not evaluate the goal because its retry request failed; ' +
          'continue working toward the condition.',
      };
    }

    const retryText = extractText(retryFinish.message).trim();
    const retryVerdict = parseVerdict(retryText);
    if (retryVerdict !== undefined) return retryVerdict;

    this.log.warn('goal.judge.transcript.retryFailed', { goalId: goal.goalId });
    return {
      ok: false,
      reason: `The judge response could not be parsed after retry; continue working toward the condition. Response: ${responseText.slice(0, 200)}`,
    };
  }
}

function parseVerdict(text: string): JudgeVerdict | undefined {
  const directResult = tryParseVerdictJson(text);
  if (directResult !== undefined) return directResult;

  const fenceMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (fenceMatch) {
    const fenceResult = tryParseVerdictJson(fenceMatch[1]!.trim());
    if (fenceResult !== undefined) return fenceResult;
  }

  const candidates = extractJsonCandidates(text);
  for (let i = candidates.length - 1; i >= 0; i--) {
    const result = tryParseVerdictJson(candidates[i]!);
    if (result !== undefined) return result;
  }

  return undefined;
}

function extractJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j]!;
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          candidates.push(text.slice(i, j + 1));
          break;
        }
      }
    }
  }
  return candidates;
}

function tryParseVerdictJson(raw: string): JudgeVerdict | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<JudgeVerdict>;
    if (typeof parsed.ok === 'boolean' && typeof parsed.reason === 'string') {
      const impossible = parsed.impossible === true;
      return {
        ok: impossible ? false : parsed.ok,
        impossible: impossible ? true : undefined,
        reason: parsed.reason,
      };
    }
  } catch {}
  return undefined;
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentGoalJudgeService,
  AgentGoalJudgeService,
  ScopeActivation.OnScopeCreated,
  'goalJudge',
);
