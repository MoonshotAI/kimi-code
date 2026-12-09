/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { AgentStatusUpdated } from '#/agent/usage/usageEvents';
import { AgentEvent2 } from '#/app/event/event2';
import { defineState } from '#/state/state';

import type { SpecBlockedKind, SpecRunState } from './specRun';

const specBlockedKindSchema = z.enum([
  'budget',
  'verifier_error',
  'contract_tamper',
  'spec_defect',
  'impossible',
  'install_pending',
  'other',
]);

const preflightSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  draftSha256: z.string(),
  ok: z.boolean(),
  at: z.number(),
  reviewerAgentId: z.string().optional(),
  summary: z.string().optional(),
});

export class SpecPreflightReviewed extends AgentEvent2<z.infer<typeof preflightSchema>> {
  static override readonly type = 'spec_run.preflight';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = preflightSchema;
}
export interface SpecPreflightReviewed {
  readonly agentId: string;
  readonly id: string;
  readonly draftSha256: string;
  readonly ok: boolean;
  readonly at: number;
  readonly reviewerAgentId?: string;
  readonly summary?: string;
}

const runStartedSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  revisionKey: z.string(),
  revisionSha256: z.string(),
});

export class SpecRunStarted extends AgentEvent2<z.infer<typeof runStartedSchema>> {
  static override readonly type = 'spec_run.started';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = runStartedSchema;
}
export interface SpecRunStarted {
  readonly agentId: string;
  readonly id: string;
  readonly revisionKey: string;
  readonly revisionSha256: string;
}

const runTurnStartedSchema = z.object({ agentId: z.string(), id: z.string() });

export class SpecRunTurnStarted extends AgentEvent2<z.infer<typeof runTurnStartedSchema>> {
  static override readonly type = 'spec_run.turn_started';
  static override readonly durable = true;
  static override readonly schema = runTurnStartedSchema;
}
export interface SpecRunTurnStarted {
  readonly agentId: string;
  readonly id: string;
}

const runSubmittedSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  round: z.number(),
});

export class SpecRunSubmitted extends AgentEvent2<z.infer<typeof runSubmittedSchema>> {
  static override readonly type = 'spec_run.submitted';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = runSubmittedSchema;
}
export interface SpecRunSubmitted {
  readonly agentId: string;
  readonly id: string;
  readonly round: number;
}

const runVerifiedSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  round: z.number(),
  ok: z.boolean(),
  reason: z.string(),
  missing: z.array(z.string()).readonly(),
  reportKey: z.string().optional(),
  reportSha256: z.string().optional(),
  items: z.array(z.unknown()).readonly().optional(),
  evidenceByTask: z.record(z.string(), z.unknown()).optional(),
});

export class SpecRunVerified extends AgentEvent2<z.infer<typeof runVerifiedSchema>> {
  static override readonly type = 'spec_run.verified';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = runVerifiedSchema;
}
export interface SpecRunVerified {
  readonly agentId: string;
  readonly id: string;
  readonly round: number;
  readonly ok: boolean;
  readonly reason: string;
  readonly missing: readonly string[];
  readonly reportKey?: string;
  readonly reportSha256?: string;
  readonly items?: readonly unknown[];
  readonly evidenceByTask?: Readonly<Record<string, unknown>>;
}

const runVerificationErroredSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  reason: z.string(),
});

export class SpecRunVerificationErrored extends AgentEvent2<
  z.infer<typeof runVerificationErroredSchema>
> {
  static override readonly type = 'spec_run.verification_errored';
  static override readonly durable = true;
  static override readonly schema = runVerificationErroredSchema;
}
export interface SpecRunVerificationErrored {
  readonly agentId: string;
  readonly id: string;
  readonly reason: string;
}

const runRecoveredSchema = z.object({ agentId: z.string(), id: z.string() });

export class SpecRunRecovered extends AgentEvent2<z.infer<typeof runRecoveredSchema>> {
  static override readonly type = 'spec_run.recovered';
  static override readonly durable = true;
  static override readonly schema = runRecoveredSchema;
}
export interface SpecRunRecovered {
  readonly agentId: string;
  readonly id: string;
}

const runCompletedSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  reason: z.string(),
});

export class SpecRunCompleted extends AgentEvent2<z.infer<typeof runCompletedSchema>> {
  static override readonly type = 'spec_run.completed';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = runCompletedSchema;
}
export interface SpecRunCompleted {
  readonly agentId: string;
  readonly id: string;
  readonly reason: string;
}

const runBlockedSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  kind: specBlockedKindSchema,
  reason: z.string(),
});

export class SpecRunBlocked extends AgentEvent2<z.infer<typeof runBlockedSchema>> {
  static override readonly type = 'spec_run.blocked';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = runBlockedSchema;
}
export interface SpecRunBlocked {
  readonly agentId: string;
  readonly id: string;
  readonly kind: SpecBlockedKind;
  readonly reason: string;
}

const runResumedSchema = z.object({ agentId: z.string(), id: z.string() });

export class SpecRunResumed extends AgentEvent2<z.infer<typeof runResumedSchema>> {
  static override readonly type = 'spec_run.resumed';
  static override readonly durable = true;
  static override readonly observable = true;
  static override readonly schema = runResumedSchema;
}
export interface SpecRunResumed {
  readonly agentId: string;
  readonly id: string;
}

const runCancelledSchema = z.object({
  agentId: z.string(),
  id: z.string(),
  reason: z.string(),
});

export class SpecRunCancelled extends AgentEvent2<z.infer<typeof runCancelledSchema>> {
  static override readonly type = 'spec_run.cancelled';
  static override readonly durable = true;
  static override readonly schema = runCancelledSchema;
}
export interface SpecRunCancelled {
  readonly agentId: string;
  readonly id: string;
  readonly reason: string;
}

export const specRunKey = defineState(
  'specRun',
  (): SpecRunState => ({ phase: 'idle', round: 0, turns: 0, verifierErrors: 0 }),
)
  .replayable({ schema: z.custom<SpecRunState>() })
  .on(SpecPreflightReviewed, (s, e) => {
    s.preflight = {
      draftSha256: e.draftSha256,
      ok: e.ok,
      at: e.at,
      reviewerAgentId: e.reviewerAgentId,
      summary: e.summary,
    };
  })
  .on(SpecRunStarted, (s, e, ctx) => {
    s.phase = 'implementing';
    s.specId = e.id;
    s.revisionKey = e.revisionKey;
    s.revisionSha256 = e.revisionSha256;
    s.round = 0;
    s.turns = 0;
    s.verifierErrors = 0;
    delete s.lastVerdict;
    delete s.blockedKind;
    delete s.blockedReason;
    ctx.emit(
      new AgentStatusUpdated({
        agentId: e.agentId,
        specMode: true,
        specGoal: { phase: 'implementing', round: 0 },
      }),
    );
  })
  .on(SpecRunTurnStarted, (s) => {
    s.turns += 1;
  })
  .on(SpecRunSubmitted, (s, e, ctx) => {
    s.phase = 'verifying';
    ctx.emit(
      new AgentStatusUpdated({
        agentId: e.agentId,
        specGoal: { phase: 'verifying', round: e.round },
      }),
    );
  })
  .on(SpecRunVerified, (s, e, ctx) => {
    s.round = e.round;
    s.verifierErrors = 0;
    s.lastVerdict = {
      ok: e.ok,
      reason: e.reason,
      missing: [...e.missing],
    };
    if (!e.ok) {
      s.phase = 'implementing';
      ctx.emit(
        new AgentStatusUpdated({
          agentId: e.agentId,
          specGoal: { phase: 'implementing', round: e.round },
        }),
      );
    }
  })
  .on(SpecRunRecovered, (s, e, ctx) => {
    s.phase = 'implementing';
    ctx.emit(
      new AgentStatusUpdated({
        agentId: e.agentId,
        specGoal: { phase: 'implementing', round: s.round },
      }),
    );
  })
  .on(SpecRunVerificationErrored, (s, e, ctx) => {
    s.phase = 'implementing';
    s.verifierErrors += 1;
    ctx.emit(
      new AgentStatusUpdated({
        agentId: e.agentId,
        specGoal: { phase: 'implementing', round: s.round },
      }),
    );
  })
  .on(SpecRunCompleted, (s, e, ctx) => {
    s.phase = 'complete';
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, specMode: false }));
  })
  .on(SpecRunBlocked, (s, e, ctx) => {
    s.phase = 'blocked';
    s.blockedKind = e.kind;
    s.blockedReason = e.reason;
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, specMode: false }));
  })
  .on(SpecRunResumed, (s, e, ctx) => {
    s.phase = 'implementing';
    s.verifierErrors = 0;
    delete s.blockedKind;
    delete s.blockedReason;
    ctx.emit(
      new AgentStatusUpdated({
        agentId: e.agentId,
        specMode: true,
        specGoal: { phase: 'implementing', round: s.round },
      }),
    );
  })
  .on(SpecRunCancelled, (s, e, ctx) => {
    s.phase = 'cancelled';
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, specMode: false }));
  });
