import { createDecorator } from '#/_base/di/instantiation';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { PermissionPolicyContext } from '#/agent/permissionPolicy/types';
import type { ApiErrorKind } from '#/features/providerCatalog/catalog/errors';
import type { Message } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

import type { ReviewCallDecisions, ReviewText } from './context';

export type AutoReviewFailureKind = 'unavailable' | 'config';

export type AutoReviewFailureReason =
  | ApiErrorKind
  | 'deadline'
  | 'config'
  | 'invalid_response'
  | 'tool_call';

export type AutoReviewOutcome =
  | { readonly decision: 'allow'; readonly risk: 'low' | 'medium' }
  | { readonly decision: 'escalate'; readonly risk: 'low' | 'medium'; readonly reason?: string }
  | { readonly decision: 'deny'; readonly risk: 'low' | 'medium' | 'high'; readonly reason?: string }
  | {
      readonly decision: 'failed';
      readonly kind: AutoReviewFailureKind;
      readonly failureReason: AutoReviewFailureReason;
      readonly reason: string;
    };

export interface SessionReviewResult {
  readonly outcome: AutoReviewOutcome;
  readonly usage?: TokenUsage;
  readonly requestId?: string;
}

export interface ProjectInstructions {
  readonly agentsMd?: string;
  readonly agentsMdPaths?: readonly string[];
}

export interface ReviewBinding {
  readonly modelAlias: string;
  readonly effort?: string;
  readonly timeoutMs: number;
}

export interface SessionReviewInput {
  readonly agentContext: AgentContext;
  readonly turnId: number;
  readonly binding: ReviewBinding;
  readonly signal: AbortSignal;
  readonly messages: readonly Message[];
  /** The messages hold entries of the project chat, which have rules of their own. */
  readonly projectChat?: true;
  /** The coordinator of a project adds work of its threads to the user's branch. */
  readonly projectMerge?: true;
}

export interface ISessionAutoReviewService {
  readonly _serviceBrand: undefined;
  assertConfigValid(): void;
  resolveBinding(mainModelAlias: string, signal: AbortSignal): Promise<ReviewBinding>;
  projectInstructions(): Promise<ProjectInstructions>;
  execute(input: SessionReviewInput): Promise<SessionReviewResult>;
}

export interface IAutoReviewService {
  readonly _serviceBrand: undefined;
  inheritedAuthorization(): readonly ReviewText[];
  humanAuthorization(): readonly ReviewText[];
  callDecisions(): ReviewCallDecisions;
  review(
    context: PermissionPolicyContext,
    trigger: string,
  ): Promise<AutoReviewOutcome>;
}

export const ISessionAutoReviewService =
  createDecorator<ISessionAutoReviewService>('sessionAutoReviewService');
export const IAutoReviewService = createDecorator<IAutoReviewService>('autoReviewService');
