import { createDecorator } from '#/_base/di/instantiation';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type { Message } from '@moonshot-ai/core/llm/message';

import type { ReviewCallDecisions, ReviewText } from './context';

export type AutoReviewFailureKind = 'unavailable' | 'config';

export type AutoReviewOutcome =
  | { readonly decision: 'allow'; readonly risk: 'low' | 'medium' }
  | { readonly decision: 'escalate'; readonly risk: 'low' | 'medium'; readonly reason?: string }
  | { readonly decision: 'deny'; readonly risk: 'low' | 'medium' | 'high'; readonly reason?: string }
  | { readonly decision: 'failed'; readonly kind: AutoReviewFailureKind; readonly reason: string };

export interface ProjectInstructions {
  readonly agentsMd?: string;
  readonly agentsMdPaths?: readonly string[];
}

export interface ReviewBinding {
  readonly modelAlias: string;
  readonly effort?: string;
  readonly cloudEffort?: string;
  readonly timeoutMs: number;
}

export interface SessionReviewInput {
  readonly agentContext: AgentContext;
  readonly turnId: number;
  readonly binding: ReviewBinding;
  readonly signal: AbortSignal;
  readonly messages: readonly Message[];
}

export interface ISessionAutoReviewService {
  readonly _serviceBrand: undefined;
  assertConfigValid(): void;
  resolveBinding(mainModelAlias: string, signal: AbortSignal): Promise<ReviewBinding>;
  projectInstructions(): Promise<ProjectInstructions>;
  execute(input: SessionReviewInput): Promise<AutoReviewOutcome>;
}

export interface IAutoReviewService {
  readonly _serviceBrand: undefined;
  inheritedAuthorization(): readonly ReviewText[];
  humanAuthorization(): readonly ReviewText[];
  callDecisions(): ReviewCallDecisions;
  review(
    context: ResolvedToolExecutionHookContext,
    trigger: string,
  ): Promise<AutoReviewOutcome>;
}

export const ISessionAutoReviewService =
  createDecorator<ISessionAutoReviewService>('sessionAutoReviewService');
export const IAutoReviewService = createDecorator<IAutoReviewService>('autoReviewService');
