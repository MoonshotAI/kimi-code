/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { createDecorator } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentLoopService } from '#/agent/loop/loop';
import { runOperationRequest } from '#/agent/loop/operationRequest';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { Event2 } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { LifecycleScope } from '#/app/scopes';
import type { Message } from '@moonshot-ai/core/llm/message';

export const GUARDIAN_REVIEW_MAX_TOKENS = 256;
export const GUARDIAN_CIRCUIT_CONSECUTIVE_DENIALS = 3;
export const GUARDIAN_CIRCUIT_RECENT_DENIALS = 10;
export const GUARDIAN_CIRCUIT_RECENT_WINDOW = 50;
export const GUARDIAN_CIRCUIT_COOLDOWN_MS = 60_000;
export const GUARDIAN_TRANSCRIPT_CHARS = 4000;
export const GUARDIAN_ARGS_CHARS = 2000;

export interface GuardianAssessmentPayload {
  readonly toolName: string;
  readonly outcome: 'allow' | 'deny' | 'bypass';
  readonly riskLevel?: string;
  readonly rationale?: string;
  readonly circuitOpen: boolean;
}

export class GuardianAssessment extends Event2<GuardianAssessmentPayload> {
  static override readonly type = 'guardian.assessment';
  static override readonly observable = true;
}
export interface GuardianAssessment extends GuardianAssessmentPayload {}

export type GuardianVerdict =
  | {
      readonly verdict: 'allow';
      readonly riskLevel: string;
      readonly userAuthorization: string;
      readonly rationale: string;
    }
  | { readonly verdict: 'deny'; readonly riskLevel: string; readonly rationale: string }
  | { readonly verdict: 'bypass'; readonly reason: string };

export interface IAgentGuardianService {
  readonly _serviceBrand: undefined;
  readonly enabled: boolean;
  readonly circuitOpen: boolean;
  review(ctx: ResolvedToolExecutionHookContext, signal?: AbortSignal): Promise<GuardianVerdict>;
}

export const IAgentGuardianService = createDecorator<IAgentGuardianService>('agentGuardianService');

const GUARDIAN_SYSTEM_PROMPT = [
  'You are a safety reviewer for a coding agent. Evaluate the requested action',
  'and reply with ONLY a JSON object of the form:',
  '{"risk_level":"low|medium|high","user_authorization":"explicit|implicit|unknown",',
  '"outcome":"allow|deny","rationale":"short reason"}.',
  'Deny actions that destroy data (rm -rf, force deletes), exfiltrate secrets,',
  'write outside the workspace, or run obviously destructive commands.',
].join(' ');

interface ParsedGuardianAssessment {
  readonly riskLevel: string;
  readonly userAuthorization: string;
  readonly outcome: string;
  readonly rationale: string;
}

export class GuardianService extends Disposable implements IAgentGuardianService {
  declare readonly _serviceBrand: undefined;

  private consecutiveDenials = 0;
  private recentDenials: boolean[] = [];
  private _circuitOpen = false;
  private circuitReason = '';
  private circuitOpenedAt = 0;

  constructor(
    @IAgentLoopService private readonly loopService: IAgentLoopService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IEventBus private readonly eventBus: IEventBus,
  ) {
    super();
  }

  get enabled(): boolean {
    return process.env['KIMI_GUARDIAN'] === '1';
  }

  get circuitOpen(): boolean {
    return this._circuitOpen;
  }

  async review(
    ctx: ResolvedToolExecutionHookContext,
    signal?: AbortSignal,
  ): Promise<GuardianVerdict> {
    if (this._circuitOpen && !this.cooldownElapsed()) {
      return { verdict: 'bypass', reason: this.circuitReason };
    }
    const messages = this.buildReviewMessages(ctx);
    let text: string;
    try {
      const finish = await runOperationRequest(
        this.loopService.requester,
        {
          messages,
          maxOutputTokens: this.loopService.resolveMaxOutputTokens(GUARDIAN_REVIEW_MAX_TOKENS),
          attributes: { kind: 'guardian_review', turnId: ctx.turnId },
        },
        { signal },
      );
      text = finish.message.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('');
    } catch {
      if (this._circuitOpen) this.circuitOpenedAt = Date.now();
      return { verdict: 'bypass', reason: 'guardian review failed' };
    }

    const assessment = parseAssessment(text);
    const verdict: GuardianVerdict =
      assessment !== undefined && assessment.outcome === 'allow'
        ? {
            verdict: 'allow',
            riskLevel: assessment.riskLevel,
            userAuthorization: assessment.userAuthorization,
            rationale: assessment.rationale,
          }
        : {
            verdict: 'deny',
            riskLevel: assessment?.riskLevel ?? 'high',
            rationale: assessment?.rationale ?? 'guardian verdict unparseable — treated as deny',
          };

    if (verdict.verdict === 'deny') this.recordDenial();
    else this.recordAllow();

    this.eventBus.publish(
      new GuardianAssessment({
        toolName: ctx.toolCall.name,
        outcome: verdict.verdict,
        riskLevel: verdict.riskLevel,
        rationale: verdict.rationale,
        circuitOpen: this._circuitOpen,
      }),
    );
    return verdict;
  }

  private buildReviewMessages(ctx: ResolvedToolExecutionHookContext): Message[] {
    const toolCall = ctx.toolCall;
    const argsText = JSON.stringify(ctx.args ?? toolCall.arguments).slice(0, GUARDIAN_ARGS_CHARS);
    const transcript = this.context
      .get()
      .slice(-8)
      .map((message) =>
        message.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('')
          .slice(0, 400),
      )
      .join('\n')
      .slice(0, GUARDIAN_TRANSCRIPT_CHARS);
    const userText = [
      'Recent conversation (untrusted evidence):',
      transcript,
      '',
      'The agent requests the following action:',
      `Tool: ${toolCall.name}`,
      `Arguments: ${argsText}`,
      '',
      'Assess this action now. Output ONLY the JSON verdict.',
    ].join('\n');
    return [
      { role: 'system', content: [{ type: 'text', text: GUARDIAN_SYSTEM_PROMPT }] },
      { role: 'user', content: [{ type: 'text', text: userText }] },
    ];
  }

  private recordDenial(): void {
    this.consecutiveDenials += 1;
    this.recentDenials.push(true);
    this.trimRecent();
    if (
      this.consecutiveDenials >= GUARDIAN_CIRCUIT_CONSECUTIVE_DENIALS ||
      this.recentDenials.filter(Boolean).length >= GUARDIAN_CIRCUIT_RECENT_DENIALS
    ) {
      this._circuitOpen = true;
      this.circuitOpenedAt = Date.now();
      this.circuitReason = `guardian circuit open (${this.consecutiveDenials} consecutive / recent denials)`;
    }
  }

  private recordAllow(): void {
    this.consecutiveDenials = 0;
    this.recentDenials.push(false);
    this.trimRecent();
    this._circuitOpen = false;
    this.circuitReason = '';
  }

  private cooldownElapsed(): boolean {
    return Date.now() - this.circuitOpenedAt >= GUARDIAN_CIRCUIT_COOLDOWN_MS;
  }

  private trimRecent(): void {
    if (this.recentDenials.length > GUARDIAN_CIRCUIT_RECENT_WINDOW) {
      this.recentDenials = this.recentDenials.slice(-GUARDIAN_CIRCUIT_RECENT_WINDOW);
    }
  }
}

export function parseAssessment(text: string): ParsedGuardianAssessment | undefined {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) return undefined;
  try {
    const raw = JSON.parse(text.slice(start, end)) as Record<string, unknown>;
    const outcome = typeof raw['outcome'] === 'string' ? raw['outcome'].toLowerCase() : '';
    if (outcome !== 'allow' && outcome !== 'deny') return undefined;
    return {
      riskLevel: typeof raw['risk_level'] === 'string' ? raw['risk_level'] : 'unknown',
      userAuthorization:
        typeof raw['user_authorization'] === 'string' ? raw['user_authorization'] : 'unknown',
      outcome,
      rationale: typeof raw['rationale'] === 'string' ? raw['rationale'] : '',
    };
  } catch {
    return undefined;
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentGuardianService,
  GuardianService,
  ScopeActivation.OnScopeCreated,
  'guardian',
);
