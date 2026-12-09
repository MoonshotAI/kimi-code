import { describe, expect, it } from 'bun:test';

import type { ServiceIdentifier, ServicesAccessor } from '#/_base/di/instantiation';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { Policy, Space, Ticket } from '#/features/superAgent/core/model';
import type { TicketStage } from '#/features/superAgent/core/stage';
import type {
  SuperAgentReportInput,
  SuperAgentSpaceContextResult,
  SuperAgentSpaceCreateInput,
  SuperAgentSpaceUpdateInput,
  SuperAgentSpaceView,
  SuperAgentSpaceWriteResult,
  SuperAgentStatus,
  SuperAgentTicketView,
} from '#/features/superAgent/engine/ports';
import {
  SUPERAGENT_ASSIGNMENT_META_KEY,
  SUPERAGENT_TICKET_META_KEY,
} from '#/features/superAgent/execution/sessionHost';
import type { ISuperAgentService } from '#/features/superAgent/execution/superAgentService';
import {
  SUPERAGENT_HANDBACK_TOOL_NAME,
  SuperAgentHandbackInputSchema,
} from '#/features/superAgent/tools/handback/handback';
import { SuperAgentAcceptTool } from '#/features/superAgent/tools/accept/acceptTool';
import { SUPERAGENT_ACCEPT_TOOL_NAME } from '#/features/superAgent/tools/accept/accept';
import { SuperAgentHandbackTool } from '#/features/superAgent/tools/handback/handbackTool';
import { SuperAgentReadTool } from '#/features/superAgent/tools/read/readTool';
import { SuperAgentRememberTool } from '#/features/superAgent/tools/remember/rememberTool';
import { SUPERAGENT_SPACE_TOOL_NAME } from '#/features/superAgent/tools/space/space';
import { SuperAgentSpaceTool } from '#/features/superAgent/tools/space/spaceTool';
import {
  SUPERAGENT_REPLY_PURPOSES,
  SuperAgentReplyInputSchema,
} from '#/features/superAgent/tools/reply/reply';
import { SuperAgentReplyTool } from '#/features/superAgent/tools/reply/replyTool';
import {
  SUPERAGENT_REPORT_STATES,
  SuperAgentReportToolInputSchema,
  type SuperAgentReportToolInput,
} from '#/features/superAgent/tools/report/report';
import { SuperAgentReportTool } from '#/features/superAgent/tools/report/reportTool';
import {
  SUPERAGENT_ROUTE_TOOL_NAME,
  SuperAgentRouteInputSchema,
} from '#/features/superAgent/tools/route/route';
import { SuperAgentRouteTool } from '#/features/superAgent/tools/route/routeTool';
import { profileIs } from '#/features/superAgent/tools/shared';
import { IAgentSuperAgentModeService } from '#/features/superAgent/mode/superAgentMode';
import { SuperAgentAnswerTool } from '#/features/superAgent/tools/answer/answerTool';
import { SuperAgentDispatchTool } from '#/features/superAgent/tools/dispatch/dispatchTool';
import { SuperAgentModeExitTool } from '#/features/superAgent/tools/modeExit/modeExitTool';
import { SUPERAGENT_STOP_TOOL_NAME } from '#/features/superAgent/tools/stop/stop';
import { SuperAgentStopTool } from '#/features/superAgent/tools/stop/stopTool';
import { SuperAgentStopTicketTool } from '#/features/superAgent/tools/stopTicket/stopTicketTool';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionMetadata, SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { toInputJsonSchema } from '#/tool/input-schema';
import type {
  ExecutableToolContext,
  ExecutableToolResult,
  ToolExecution,
} from '#/tool/toolContract';

function outputJson(value: unknown): string {
  return JSON.stringify(value) ?? '';
}

const EMPTY_CONTEXT = {
  turnId: 0,
  toolCallId: 'call-1',
  signal: new AbortController().signal,
} as ExecutableToolContext;

function run<T>(
  tool: { resolveExecution(input: T): ToolExecution },
  input: T,
): Promise<ExecutableToolResult> {
  const execution = tool.resolveExecution(input);
  if (!('execute' in execution) || execution.execute === undefined) {
    throw new Error('expected a runnable execution');
  }
  return execution.execute(EMPTY_CONTEXT);
}

interface RecordedReport {
  readonly ticketId: string;
  readonly input: SuperAgentReportInput;
}

class FakeEngine {
  readonly assessments: { readonly evaluationId: string; readonly assessment: unknown }[] = [];
  readonly reports: RecordedReport[] = [];
  readonly reportAssignments: (string | undefined)[] = [];
  readonly reportWorkerSessions: (string | undefined)[] = [];
  readonly replies: {
    readonly ticketId: string;
    readonly text: string;
    readonly purpose: string;
  }[] = [];
  readonly replyAssignments: (string | undefined)[] = [];
  readonly replyWorkerSessions: (string | undefined)[] = [];
  readonly closes: { readonly ticketId: string; readonly input: unknown }[] = [];
  readonly closeAssignments: (string | undefined)[] = [];
  readonly closeWorkerSessions: (string | undefined)[] = [];
  readonly accepts: { readonly ticketId: string; readonly reason?: string }[] = [];
  acceptResult: { readonly accepted: boolean; readonly reason?: string } = { accepted: true };
  acceptError: Error | undefined;
  reportError: Error | undefined;
  replyError: Error | undefined;
  closeError: Error | undefined;
  reportRejection: string | undefined;
  ignoredReason: string | undefined;

  submitAssessment(evaluationId: string, assessment: unknown): Promise<unknown> {
    this.assessments.push({ evaluationId, assessment });
    if (this.ignoredReason !== undefined) {
      return Promise.resolve({ status: 'ignored', evaluationId, reason: this.ignoredReason });
    }
    return Promise.resolve({
      status: 'decided',
      evaluationId,
      decision: { kind: 'accept', title: 'Fix', scope: 'issue#1', reason: 'asked', rules: ['r1'] },
      ticketId: 'ticket_1',
    });
  }

  reportAssignment(
    ticketId: string,
    input: SuperAgentReportInput,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<unknown> {
    if (this.reportError !== undefined) return Promise.reject(this.reportError);
    this.reports.push({ ticketId, input });
    this.reportAssignments.push(assignmentId);
    this.reportWorkerSessions.push(workerSessionId);
    if (this.reportRejection !== undefined) {
      return Promise.resolve({ accepted: false, ticketId, reason: this.reportRejection });
    }
    return Promise.resolve({
      accepted: true,
      ticketId,
      stage: { stage: 'person', action: 'review' } satisfies TicketStage,
    });
  }

  replyTicket(
    ticketId: string,
    text: string,
    purpose: string,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    if (this.replyError !== undefined) return Promise.reject(this.replyError);
    this.replies.push({ ticketId, text, purpose });
    this.replyAssignments.push(assignmentId);
    this.replyWorkerSessions.push(workerSessionId);
    return Promise.resolve(true);
  }

  closeTicket(
    ticketId: string,
    input: unknown,
    assignmentId?: string,
    workerSessionId?: string,
  ): Promise<boolean> {
    if (this.closeError !== undefined) return Promise.reject(this.closeError);
    this.closes.push({ ticketId, input });
    this.closeAssignments.push(assignmentId);
    this.closeWorkerSessions.push(workerSessionId);
    return Promise.resolve(true);
  }

  acceptTicket(ticketId: string, reason?: string): Promise<unknown> {
    if (this.acceptError !== undefined) return Promise.reject(this.acceptError);
    this.accepts.push({ ticketId, ...(reason === undefined ? {} : { reason }) });
    if (this.acceptResult.accepted) return Promise.resolve({ accepted: true, ticketId });
    return Promise.resolve({
      accepted: false,
      ticketId,
      reason: this.acceptResult.reason ?? 'not-ready',
    });
  }
}

const POLICY: Policy = { version: 'policy-1', acceptMode: 'observe', rules: [], sources: {} };

function spaceOf(id = 'space_1', name = 'Research'): Space {
  return { id, name, createdAt: 0, updatedAt: 0 };
}

function ticketOf(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'ticket_1',
    title: 'Fix the parser',
    scope: 'issue#1',
    mandate: {
      id: 'mandate_1',
      policyVersion: 'policy-1',
      scope: 'issue#1',
      strength: 'explicit',
      rules: ['r1'],
      actor: { source: 'inbox', id: 'alice' },
      source: 'inbox',
      basis: { via: 'addressed' },
    },
    createdAt: 0,
    updatedAt: 0,
    subscriptions: ['issue#1'],
    assignment: {
      id: 'assignment_1',
      workerSessionId: 'superagent-worker-ticket_1',
      state: 'running',
    },
    ...overrides,
  };
}

class FakeService {
  readonly engine = new FakeEngine();
  readonly views = new Map<string, SuperAgentTicketView>();
  readonly remembered: Record<string, unknown>[] = [];
  readonly routable = new Set<string>();
  readonly routerStops: { readonly sessionId: string; readonly ticketId: string }[] = [];
  routerStopResult: { readonly status: string; readonly detail?: string } = {
    status: 'stopped',
  };
  readonly spaceViews: SuperAgentSpaceView[] = [];
  readonly spaceCreates: SuperAgentSpaceCreateInput[] = [];
  readonly spaceUpdates: {
    readonly spaceId: string;
    readonly input: SuperAgentSpaceUpdateInput;
  }[] = [];
  createSpaceResult: SuperAgentSpaceWriteResult = { status: 'created', space: spaceOf() };
  updateSpaceResult: SuperAgentSpaceWriteResult = { status: 'updated', space: spaceOf() };
  spaceContextResult: SuperAgentSpaceContextResult = { status: 'read', revision: 'c1' };
  writeSpaceContextResult: SuperAgentSpaceContextResult = {
    status: 'written',
    revision: 'c2',
  };
  readonly spaceContextWrites: {
    readonly spaceId: string;
    readonly context: string;
    readonly revision: string;
  }[] = [];
  readonly service: ISuperAgentService;

  constructor(tickets: readonly SuperAgentTicketView[] = []) {
    for (const view of tickets) this.views.set(view.ticket.id, view);
    this.service = {
      workspace: { workspaceId: 'ws-1', root: '/repo' },
      runtime: {
        engine: this.engine,
        canRouteEvaluation: (sessionId: string, evaluationId: string) =>
          this.routable.has(`${sessionId}\u0000${evaluationId}`),
        stopTicketFromRouter: (sessionId: string, ticketId: string) => {
          this.routerStops.push({ sessionId, ticketId });
          return Promise.resolve(
            this.routerStopResult.status === 'stopped'
              ? { status: 'stopped', ticketId }
              : { status: 'refused', ticketId, detail: this.routerStopResult.detail ?? '' },
          );
        },
      },
      ticket: (ticketId: string) => this.views.get(ticketId),
      tickets: () => [...this.views.values()],
      spaces: () => this.spaceViews,
      space: (spaceId: string) => this.spaceViews.find((view) => view.space.id === spaceId),
      spaceContext: () => this.spaceContextResult,
      writeSpaceContext: (spaceId: string, context: string, revision: string) => {
        this.spaceContextWrites.push({ spaceId, context, revision });
        return Promise.resolve(this.writeSpaceContextResult);
      },
      createSpace: (input: SuperAgentSpaceCreateInput) => {
        this.spaceCreates.push(input);
        return Promise.resolve(this.createSpaceResult);
      },
      updateSpace: (spaceId: string, input: SuperAgentSpaceUpdateInput) => {
        this.spaceUpdates.push({ spaceId, input });
        return Promise.resolve(this.updateSpaceResult);
      },
      workingState: () => [],
      rememberWorkingState: (input: Record<string, unknown>) => {
        this.remembered.push(input);
        return Promise.resolve({
          id: 'state_1',
          ...input,
          status: 'active',
          createdAt: 0,
          updatedAt: 0,
        });
      },
      policy: () => POLICY,
      status: () =>
        ({
          tickets: {
            open: this.views.size,
            ended: 0,
            attention: 0,
            review: 0,
            working: 0,
            idle: 0,
          },
        }) as SuperAgentStatus,
      sources: () => [],
      worktreeDiff: () => Promise.resolve(undefined),
    } as unknown as ISuperAgentService;
  }

  allowRoute(sessionId: string, evaluationId: string): void {
    this.routable.add(`${sessionId}\u0000${evaluationId}`);
  }
}

function sessionContextOf(sessionId: string): ISessionContext {
  return { sessionId } as unknown as ISessionContext;
}

function metadataWith(custom: Readonly<Record<string, unknown>>): ISessionMetadata {
  return {
    read: () =>
      Promise.resolve({
        id: 'session-1',
        createdAt: 0,
        updatedAt: 0,
        archived: false,
        custom: { ...custom },
      } satisfies SessionMeta),
  } as unknown as ISessionMetadata;
}

function loopAccessor(profileName: string): ServicesAccessor {
  const loop = { data: () => ({ profileName }) };
  const entries: ReadonlyArray<readonly [ServiceIdentifier<unknown>, unknown]> = [
    [IAgentLoopService, loop],
  ];
  return {
    get<T>(id: ServiceIdentifier<T>): T {
      for (const [key, value] of entries) if (key === id) return value as T;
      throw new Error('unexpected service');
    },
  };
}

describe('superagent tool schemas', () => {
  it('never lets the model supply a ticket id to SuperAgentReport', () => {
    const schema = toInputJsonSchema(SuperAgentReportToolInputSchema) as {
      properties: Record<string, unknown>;
      required?: readonly string[];
    };
    expect(Object.keys(schema.properties)).toEqual([
      'state',
      'summary',
      'question',
      'pullRequest',
      'evidence',
    ]);
    expect(schema.required).toEqual(['state', 'summary']);
    expect(schema.properties).not.toHaveProperty('ticketId');
  });

  it('keeps the capability ids out of every action tool schema', () => {
    const propertiesOf = (
      schema: Parameters<typeof toInputJsonSchema>[0],
    ): readonly string[] =>
      Object.keys(
        (toInputJsonSchema(schema) as { properties: Record<string, unknown> }).properties,
      );
    expect(propertiesOf(SuperAgentRouteInputSchema)).toEqual(['evaluationId', 'assessment']);
    expect(propertiesOf(SuperAgentReplyInputSchema)).toEqual(['text', 'purpose']);
    expect(propertiesOf(SuperAgentHandbackInputSchema)).toEqual(['reason']);
    for (const schema of [
      SuperAgentRouteInputSchema,
      SuperAgentReportToolInputSchema,
      SuperAgentReplyInputSchema,
      SuperAgentHandbackInputSchema,
    ]) {
      const properties = propertiesOf(schema);
      expect(properties).not.toContain('ticketId');
      expect(properties).not.toContain('assignmentId');
    }
    expect(SUPERAGENT_ROUTE_TOOL_NAME).toBe('SuperAgentRoute');
    expect(SUPERAGENT_HANDBACK_TOOL_NAME).toBe('SuperAgentHandback');
  });

  it('exposes every report state and reply purpose', () => {
    expect([...SUPERAGENT_REPORT_STATES]).toEqual([
      'progress',
      'waiting',
      'ready',
      'blocked',
      'failed',
      'dropped',
    ]);
    expect([...SUPERAGENT_REPLY_PURPOSES]).toEqual(['acknowledgement', 'answer', 'result']);
  });
});

describe('superagent tool profile gating', () => {
  it('gates the router tools to the router profile and the worker tools to the worker', () => {
    expect(profileIs(loopAccessor('superagent-router'), 'superagent-router')).toBe(true);
    expect(profileIs(loopAccessor('superagent-router'), 'superagent-worker')).toBe(false);
    expect(profileIs(loopAccessor('agent'), 'superagent-router')).toBe(false);
    expect(profileIs(loopAccessor('superagent-worker'), 'superagent-worker')).toBe(true);
  });
});

const ROUTER_SESSION = 'superagent-router-ws-1';
const OTHER_ROUTER_SESSION = 'superagent-router-other';
const WORKER_SESSION = 'superagent-worker-ticket_1';
const OTHER_WORKER_SESSION = 'superagent-worker-other';

const ASSESSMENT = {
  decision: 'accept' as const,
  ruleAssessments: [{ ruleId: 'r1', matched: true, reason: 'the message asks for a fix' }],
  direction: {
    implementationRequested: true,
    targetBasis: 'specified' as const,
    requiresDesignDecision: false,
    evidence: 'fix the parser',
  },
  title: 'Fix the parser',
  scope: 'issue#1',
  reason: 'the person asks for the fix',
  intentEvidence: 'please fix the parser',
};

describe('SuperAgentRouteTool', () => {
  it('submits the assessment for a candidate delivered to this router session', async () => {
    const fake = new FakeService();
    fake.allowRoute(ROUTER_SESSION, 'evaluation_1');
    const tool = new SuperAgentRouteTool(fake.service, sessionContextOf(ROUTER_SESSION));

    const result = await run(tool, { evaluationId: 'evaluation_1', assessment: ASSESSMENT });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.output) ?? '').toContain('accept');
    expect(fake.engine.assessments).toEqual([
      { evaluationId: 'evaluation_1', assessment: ASSESSMENT },
    ]);
  });

  it('rejects a candidate delivered to another router session', async () => {
    const fake = new FakeService();
    fake.allowRoute(OTHER_ROUTER_SESSION, 'evaluation_1');
    const tool = new SuperAgentRouteTool(fake.service, sessionContextOf(ROUTER_SESSION));

    const result = await run(tool, { evaluationId: 'evaluation_1', assessment: ASSESSMENT });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain(
      'was not delivered to this router session',
    );
    expect(fake.engine.assessments).toHaveLength(0);
  });

  it('rejects an invented evaluation id', async () => {
    const fake = new FakeService();
    fake.allowRoute(ROUTER_SESSION, 'evaluation_1');
    const tool = new SuperAgentRouteTool(fake.service, sessionContextOf(ROUTER_SESSION));

    const result = await run(tool, {
      evaluationId: 'evaluation_invented',
      assessment: ASSESSMENT,
    });

    expect(result.isError).toBe(true);
    expect(fake.engine.assessments).toHaveLength(0);
  });

  it('leaves a decided candidate rejected by the engine', async () => {
    const fake = new FakeService();
    fake.allowRoute(ROUTER_SESSION, 'evaluation_1');
    fake.engine.ignoredReason = 'already-decided';
    const tool = new SuperAgentRouteTool(fake.service, sessionContextOf(ROUTER_SESSION));

    const result = await run(tool, { evaluationId: 'evaluation_1', assessment: ASSESSMENT });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.output) ?? '').toContain('already-decided');
    expect(fake.engine.assessments).toHaveLength(1);
  });
});

describe('SuperAgentStopTool', () => {
  it('stops through the router-scoped path with the calling session', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentStopTool(fake.service, sessionContextOf(ROUTER_SESSION));

    const result = await run(tool, { ticketId: 'ticket_1', reason: 'the person asked to stop' });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.output) ?? '').toContain('ticket_1 stopped');
    expect(fake.routerStops).toEqual([{ sessionId: ROUTER_SESSION, ticketId: 'ticket_1' }]);
    expect(SUPERAGENT_STOP_TOOL_NAME).toBe('SuperAgentStop');
  });

  it('surfaces a refusal from the engine as an error', async () => {
    const fake = new FakeService();
    fake.routerStopResult = {
      status: 'refused',
      detail: 'Ticket ticket_1 was not announced to this router session, so it cannot be stopped from here.',
    };
    const tool = new SuperAgentStopTool(fake.service, sessionContextOf(ROUTER_SESSION));

    const result = await run(tool, { ticketId: 'ticket_1', reason: 'a comment said stop' });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain('was not announced to this router session');
  });
});

describe('SuperAgentAcceptTool', () => {
  it('accepts a ticket through the engine and forwards the review reason', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentAcceptTool(fake.service);

    const result = await run(tool, { ticketId: 'ticket_1', reason: 'reviewed the diff' });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.output) ?? '').toContain('ticket_1 accepted');
    expect(fake.engine.accepts).toEqual([{ ticketId: 'ticket_1', reason: 'reviewed the diff' }]);
    expect(SUPERAGENT_ACCEPT_TOOL_NAME).toBe('SuperAgentAccept');
  });

  it('surfaces a ticket without a ready report as an error', async () => {
    const fake = new FakeService();
    fake.engine.acceptResult = { accepted: false, reason: 'not-ready' };
    const tool = new SuperAgentAcceptTool(fake.service);

    const result = await run(tool, { ticketId: 'ticket_1' });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain('no ready report');
    expect(fake.engine.accepts).toHaveLength(1);
  });

  it('explains why a ticket that follows a pull request cannot be accepted', async () => {
    const fake = new FakeService();
    fake.engine.acceptResult = { accepted: false, reason: 'pull-request' };
    const tool = new SuperAgentAcceptTool(fake.service);

    const result = await run(tool, { ticketId: 'ticket_1' });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain('follows a pull request');
  });
});

describe('SuperAgentReportTool', () => {
  it('reports against the bound ticket and never a model-supplied id', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({ [SUPERAGENT_TICKET_META_KEY]: 'ticket_1' }),
      sessionContextOf(WORKER_SESSION),
    );
    const result = await run(tool, { state: 'ready', summary: 'branch agent/x, PR #7' });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.output) ?? '').toContain('ticket_1');
    expect(fake.engine.reports).toEqual([
      { ticketId: 'ticket_1', input: { state: 'ready', summary: 'branch agent/x, PR #7' } },
    ]);
  });

  it('refuses without a ticket binding and calls nothing', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({}),
      sessionContextOf(WORKER_SESSION),
    );
    const result = await run(tool, { state: 'progress', summary: 'still working' });
    expect(result.isError).toBe(true);
    expect(fake.engine.reports).toHaveLength(0);
  });

  it('forwards a structured pull request reference to the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({ [SUPERAGENT_TICKET_META_KEY]: 'ticket_1' }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, {
      state: 'ready',
      summary: 'branch agent/x, PR #7',
      pullRequest: { number: 7 },
    });

    expect(result.isError).toBeFalsy();
    expect(fake.engine.reports).toEqual([
      {
        ticketId: 'ticket_1',
        input: {
          state: 'ready',
          summary: 'branch agent/x, PR #7',
          pullRequest: { number: 7 },
        },
      },
    ]);
  });

  it('surfaces the engine question requirement', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.reportError = new Error(
      'a blocked report for ticket_1 must carry one concrete question',
    );
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({ [SUPERAGENT_TICKET_META_KEY]: 'ticket_1' }),
      sessionContextOf(WORKER_SESSION),
    );
    const result = await run(tool, { state: 'blocked', summary: 'need a decision' });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain('one concrete question');
  });

  it('reports with the assignment bound in session metadata, never a model-supplied id', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(WORKER_SESSION),
    );
    const args = {
      state: 'progress',
      summary: 'half done',
      ticketId: 'ticket_other',
      assignmentId: 'assignment_forged',
    } as unknown as SuperAgentReportToolInput;

    const result = await run(tool, args);

    expect(result.isError).toBeFalsy();
    expect(fake.engine.reports).toEqual([
      {
        ticketId: 'ticket_1',
        input: { state: 'progress', summary: 'half done', assignmentId: 'assignment_1' },
      },
    ]);
    expect(fake.engine.reportAssignments).toEqual(['assignment_1']);
  });

  it('surfaces a stale assignment rejection from the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.reportRejection = 'stale-assignment';
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_0',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { state: 'progress', summary: 'late report' });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain('no longer holds');
  });

  it('reports with the calling worker session', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { state: 'progress', summary: 'half done' });

    expect(result.isError).toBeFalsy();
    expect(fake.engine.reportAssignments).toEqual(['assignment_1']);
    expect(fake.engine.reportWorkerSessions).toEqual([WORKER_SESSION]);
  });

  it('surfaces a worker session rejection from the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.reportRejection = 'stale-assignment';
    const tool = new SuperAgentReportTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(OTHER_WORKER_SESSION),
    );

    const result = await run(tool, { state: 'progress', summary: 'from another session' });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output) ?? '').toContain('no longer holds');
    expect(fake.engine.reportWorkerSessions).toEqual([OTHER_WORKER_SESSION]);
  });
});

describe('SuperAgentReplyTool', () => {
  it('queues a reply on the bound ticket', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReplyTool(
      fake.service,
      metadataWith({ [SUPERAGENT_TICKET_META_KEY]: 'ticket_1' }),
      sessionContextOf(WORKER_SESSION),
    );
    const result = await run(tool, { text: 'I am on it.', purpose: 'acknowledgement' });
    expect(result.isError).toBeFalsy();
    expect(fake.engine.replies).toEqual([
      { ticketId: 'ticket_1', text: 'I am on it.', purpose: 'acknowledgement' },
    ]);
  });

  it('replies with the assignment bound in session metadata', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReplyTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { text: 'I am on it.', purpose: 'acknowledgement' });

    expect(result.isError).toBeFalsy();
    expect(fake.engine.replies).toHaveLength(1);
    expect(fake.engine.replyAssignments).toEqual(['assignment_1']);
  });

  it('surfaces a stale assignment rejection from the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.replyError = new Error(
      'the call for ticket_1 came from assignment assignment_0, but the ticket is bound to assignment_1',
    );
    const tool = new SuperAgentReplyTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_0',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { text: 'I am on it.', purpose: 'acknowledgement' });

    expect(result.isError).toBe(true);
    expect(outputJson(result.output)).toContain('assignment_0');
  });

  it('replies with the calling worker session', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReplyTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { text: 'I am on it.', purpose: 'acknowledgement' });

    expect(result.isError).toBeFalsy();
    expect(fake.engine.replyAssignments).toEqual(['assignment_1']);
    expect(fake.engine.replyWorkerSessions).toEqual([WORKER_SESSION]);
  });

  it('surfaces a worker session rejection from the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.replyError = new Error(
      `the call for ticket_1 came from session ${OTHER_WORKER_SESSION}, but the ticket is bound to worker session ${WORKER_SESSION}`,
    );
    const tool = new SuperAgentReplyTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(OTHER_WORKER_SESSION),
    );

    const result = await run(tool, { text: 'I am on it.', purpose: 'acknowledgement' });

    expect(result.isError).toBe(true);
    expect(outputJson(result.output)).toContain(OTHER_WORKER_SESSION);
  });
});

describe('SuperAgentHandbackTool', () => {
  it('closes the bound ticket as dropped', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentHandbackTool(
      fake.service,
      metadataWith({ [SUPERAGENT_TICKET_META_KEY]: 'ticket_1' }),
      sessionContextOf(WORKER_SESSION),
    );
    const result = await run(tool, { reason: 'the request is outside the mandate' });
    expect(result.isError).toBeFalsy();
    expect(fake.engine.closes).toEqual([
      {
        ticketId: 'ticket_1',
        input: { outcome: 'dropped', reason: 'the request is outside the mandate' },
      },
    ]);
  });

  it('hands back with the assignment bound in session metadata', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentHandbackTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { reason: 'the request is outside the mandate' });

    expect(result.isError).toBeFalsy();
    expect(fake.engine.closes).toHaveLength(1);
    expect(fake.engine.closeAssignments).toEqual(['assignment_1']);
  });

  it('surfaces a stale assignment rejection from the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.closeError = new Error(
      'the call for ticket_1 came from assignment assignment_0, but the ticket is bound to assignment_1',
    );
    const tool = new SuperAgentHandbackTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_0',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { reason: 'the request is outside the mandate' });

    expect(result.isError).toBe(true);
    expect(outputJson(result.output)).toContain('assignment_0');
  });

  it('hands back with the calling worker session', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentHandbackTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(WORKER_SESSION),
    );

    const result = await run(tool, { reason: 'the request is outside the mandate' });

    expect(result.isError).toBeFalsy();
    expect(fake.engine.closeAssignments).toEqual(['assignment_1']);
    expect(fake.engine.closeWorkerSessions).toEqual([WORKER_SESSION]);
  });

  it('surfaces a worker session rejection from the engine', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.engine.closeError = new Error(
      `the call for ticket_1 came from session ${OTHER_WORKER_SESSION}, but the ticket is bound to worker session ${WORKER_SESSION}`,
    );
    const tool = new SuperAgentHandbackTool(
      fake.service,
      metadataWith({
        [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
        [SUPERAGENT_ASSIGNMENT_META_KEY]: 'assignment_1',
      }),
      sessionContextOf(OTHER_WORKER_SESSION),
    );

    const result = await run(tool, { reason: 'the request is outside the mandate' });

    expect(result.isError).toBe(true);
    expect(outputJson(result.output)).toContain(OTHER_WORKER_SESSION);
  });
});

describe('SuperAgentReadTool', () => {
  it('renders the bound ticket', async () => {
    const view: SuperAgentTicketView = {
      ticket: ticketOf({
        latestReport: {
          state: 'blocked',
          summary: 'need a schema decision',
          question: 'Which schema?',
          at: 0,
        },
        attention: { id: 'attention_1', question: 'Which schema?', since: 0, status: 'pending' },
      }),
      stage: { stage: 'person', action: 'answer' },
    };
    const fake = new FakeService([view]);
    const tool = new SuperAgentReadTool(
      fake.service,
      metadataWith({ [SUPERAGENT_TICKET_META_KEY]: 'ticket_1' }),
    );
    const result = await run(tool, {});
    expect(result.isError).toBeFalsy();
    expect(outputJson(result.output)).toContain('ticket ticket_1: Fix the parser');
    expect(outputJson(result.output)).toContain('stage: person/answer');
    expect(outputJson(result.output)).toContain('Which schema?');
  });

  it('lists the policy and open tickets when no ticket is bound', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    const tool = new SuperAgentReadTool(fake.service, metadataWith({}));
    const result = await run(tool, {});
    expect(outputJson(result.output)).toContain('policy policy-1 (mode observe');
    expect(outputJson(result.output)).toContain('ticket_1 [working]');
  });

  it('lists the spaces with their open-ticket counts', async () => {
    const fake = new FakeService([{ ticket: ticketOf(), stage: { stage: 'working' } }]);
    fake.spaceViews.push({
      space: spaceOf('space_1', 'Research'),
      counts: { open: 1, ended: 0 },
    });
    const tool = new SuperAgentReadTool(fake.service, metadataWith({}));

    const result = await run(tool, {});

    expect(outputJson(result.output)).toContain('spaces:');
    expect(outputJson(result.output)).toContain('space_1 (Research): 1 open');
  });

  it('rejects an unknown ticket id', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentReadTool(fake.service, metadataWith({}));
    const result = await run(tool, { ticketId: 'ticket_missing' });
    expect(result.isError).toBe(true);
    expect(outputJson(result.output)).toContain('Unknown superagent ticket ticket_missing');
  });
});

interface ModeServiceCalls {
  readonly dispatches: {
    readonly title: string;
    readonly scope: string;
    readonly instruction: string;
    readonly sessionId?: string;
    readonly space?: string;
  }[];
  readonly answers: { readonly ticketId: string; readonly answer: string }[];
  readonly stops: { readonly ticketId: string; readonly reason?: string }[];
}

function modeService(options: {
  readonly dispatchResult?: unknown;
  readonly answerResult?: boolean;
  readonly stopResult?: boolean;
  readonly error?: Error;
}): { readonly service: ISuperAgentService; readonly calls: ModeServiceCalls } {
  const calls: ModeServiceCalls = { dispatches: [], answers: [], stops: [] };
  const service = {
    dispatch: (request: {
      title: string;
      scope: string;
      instruction: string;
      sessionId?: string;
      space?: string;
    }) => {
      calls.dispatches.push(request);
      if (options.error !== undefined) return Promise.reject(options.error);
      return Promise.resolve(
        options.dispatchResult ?? {
          status: 'dispatched',
          ticketId: 'ticket_9',
          stage: { stage: 'working', action: 'queued' },
        },
      );
    },
    answerAttention: (ticketId: string, answer: string) => {
      calls.answers.push({ ticketId, answer });
      if (options.error !== undefined) return Promise.reject(options.error);
      return Promise.resolve(options.answerResult ?? true);
    },
    stopTicket: (ticketId: string, reason?: string) => {
      calls.stops.push({ ticketId, reason });
      if (options.error !== undefined) return Promise.reject(options.error);
      return Promise.resolve(options.stopResult ?? true);
    },
  } as unknown as ISuperAgentService;
  return { service, calls };
}

describe('SuperAgentSpaceTool', () => {
  it('creates a space with its goal and context', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentSpaceTool(fake.service);

    const result = await run(tool, {
      action: 'create',
      name: 'Research',
      goal: 'survey the parser',
      context: 'use the RFCs in docs/',
    });

    expect(result.isError).toBeFalsy();
    expect(outputJson(result.output)).toContain('space_1');
    expect(fake.spaceCreates).toEqual([
      { name: 'Research', goal: 'survey the parser', context: 'use the RFCs in docs/' },
    ]);
    expect(SUPERAGENT_SPACE_TOOL_NAME).toBe('SuperAgentSpace');
  });

  it('resolves a space by name when updating it', async () => {
    const fake = new FakeService();
    fake.spaceViews.push({
      space: spaceOf('space_1', 'Research'),
      counts: { open: 1, ended: 0 },
    });
    const tool = new SuperAgentSpaceTool(fake.service);

    const result = await run(tool, { action: 'update', space: 'research', goal: 'new goal' });

    expect(result.isError).toBeFalsy();
    expect(fake.spaceUpdates).toEqual([{ spaceId: 'space_1', input: { goal: 'new goal' } }]);
  });

  it('lists spaces with open counts and goals', async () => {
    const fake = new FakeService();
    fake.spaceViews.push({
      space: { ...spaceOf('space_1', 'Research'), goal: 'ship it' },
      counts: { open: 2, ended: 1 },
    });
    const tool = new SuperAgentSpaceTool(fake.service);

    const result = await run(tool, { action: 'list' });

    expect(outputJson(result.output)).toContain(
      'space_1 (Research): 2 open, 1 ended — ship it',
    );
  });

  it('reads a space context with its revision', async () => {
    const fake = new FakeService();
    fake.spaceViews.push({
      space: spaceOf('space_1', 'Research'),
      counts: { open: 0, ended: 0 },
    });
    fake.spaceContextResult = { status: 'read', context: 'use the RFCs', revision: 'c1' };
    const tool = new SuperAgentSpaceTool(fake.service);

    const result = await run(tool, { action: 'context', space: 'Research' });

    expect(result.isError).toBeFalsy();
    expect(outputJson(result.output)).toContain('revision c1');
    expect(outputJson(result.output)).toContain('use the RFCs');
  });

  it('writes a space context with the revision and surfaces a conflict', async () => {
    const fake = new FakeService();
    fake.spaceViews.push({
      space: spaceOf('space_1', 'Research'),
      counts: { open: 0, ended: 0 },
    });
    const tool = new SuperAgentSpaceTool(fake.service);

    const written = await run(tool, {
      action: 'context-write',
      space: 'Research',
      context: 'v2',
      revision: 'c1',
    });

    expect(written.isError).toBeFalsy();
    expect(fake.spaceContextWrites).toEqual([
      { spaceId: 'space_1', context: 'v2', revision: 'c1' },
    ]);

    fake.writeSpaceContextResult = { status: 'refused', reason: 'revision' };
    const conflict = await run(tool, {
      action: 'context-write',
      space: 'Research',
      context: 'v3',
      revision: 'c1',
    });

    expect(conflict.isError).toBe(true);
    expect(outputJson(conflict.output)).toContain('the revision changed');
  });

  it('rejects an unknown space', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentSpaceTool(fake.service);

    const result = await run(tool, { action: 'get', space: 'missing' });

    expect(result.isError).toBe(true);
    expect(outputJson(result.output)).toContain('Unknown superagent space missing');
  });
});

describe('SuperAgentDispatchTool', () => {
  it('creates a ticket from the person request and reports the worker hand-off', async () => {
    const { service, calls } = modeService({});
    const tool = new SuperAgentDispatchTool(service, sessionContextOf('coordinator-session'));

    const result = await run(tool, {
      title: 'Fix the flaky checkout test',
      scope: 'checkout',
      instruction: 'reproduce it and fix it',
    });

    expect(calls.dispatches).toEqual([
      {
        title: 'Fix the flaky checkout test',
        scope: 'checkout',
        instruction: 'reproduce it and fix it',
        sessionId: 'coordinator-session',
      },
    ]);
    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('ticket_9');
    expect(result.output).toContain('worker session');
  });

  it('forwards the space to a dispatched ticket', async () => {
    const { service, calls } = modeService({});
    const tool = new SuperAgentDispatchTool(service, sessionContextOf('coordinator-session'));

    const result = await run(tool, {
      title: 'Survey the parser',
      scope: 'research',
      instruction: 'read the parser and list the gaps',
      space: 'Research',
    });

    expect(result.isError).toBeFalsy();
    expect(calls.dispatches).toEqual([
      {
        title: 'Survey the parser',
        scope: 'research',
        instruction: 'read the parser and list the gaps',
        sessionId: 'coordinator-session',
        space: 'Research',
      },
    ]);
  });

  it('surfaces a refused dispatch as an error', async () => {
    const { service } = modeService({ dispatchResult: { status: 'refused', reason: 'paused' } });
    const tool = new SuperAgentDispatchTool(service, sessionContextOf('coordinator-session'));

    const result = await run(tool, { title: 't', scope: 's', instruction: 'i' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('paused');
  });

  it('surfaces an engine failure as an error', async () => {
    const { service } = modeService({ error: new Error('engine stopped') });
    const tool = new SuperAgentDispatchTool(service, sessionContextOf('coordinator-session'));

    const result = await run(tool, { title: 't', scope: 's', instruction: 'i' });

    expect(result.isError).toBe(true);
  });
});

describe('SuperAgentAnswerTool', () => {
  it('answers the pending question of a ticket', async () => {
    const { service, calls } = modeService({});
    const tool = new SuperAgentAnswerTool(service);

    const result = await run(tool, { ticketId: 'ticket_1', answer: 'use the 2.x line' });

    expect(calls.answers).toEqual([{ ticketId: 'ticket_1', answer: 'use the 2.x line' }]);
    expect(result.isError).toBeUndefined();
  });

  it('reports a ticket with no attention to answer as an error', async () => {
    const { service } = modeService({ answerResult: false });
    const tool = new SuperAgentAnswerTool(service);

    const result = await run(tool, { ticketId: 'ticket_1', answer: 'x' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('no attention to answer or follow up on');
  });
});

describe('SuperAgentStopTicketTool', () => {
  it('stops a ticket with the person authority', async () => {
    const { service, calls } = modeService({});
    const tool = new SuperAgentStopTicketTool(service);

    const result = await run(tool, { ticketId: 'ticket_1', reason: 'no longer needed' });

    expect(calls.stops).toEqual([{ ticketId: 'ticket_1', reason: 'no longer needed' }]);
    expect(result.isError).toBeUndefined();
  });

  it('reports a ticket that could not be stopped as an error', async () => {
    const { service } = modeService({ stopResult: false });
    const tool = new SuperAgentStopTicketTool(service);

    const result = await run(tool, { ticketId: 'ticket_1' });

    expect(result.isError).toBe(true);
  });
});

describe('SuperAgentModeExitTool', () => {
  it('leaves superagent mode', async () => {
    let exited = 0;
    const mode = {
      exit: () => {
        exited += 1;
        return Promise.resolve();
      },
    } as unknown as IAgentSuperAgentModeService;
    const tool = new SuperAgentModeExitTool(mode);

    const result = await run(tool, {});

    expect(exited).toBe(1);
    expect(result.output).toContain('SuperAgent mode is off');
  });
});

describe('SuperAgentRememberTool', () => {
  it('records a global constraint', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentRememberTool(fake.service);

    const result = await run(tool, {
      kind: 'constraint',
      text: 'Keep the public API stable.',
      scope: 'global',
    });

    expect(result.isError).toBeFalsy();
    expect(outputJson(result.output)).toContain('state_1');
    expect(fake.remembered).toHaveLength(1);
    expect(fake.remembered[0]?.['scope']).toEqual({ kind: 'global' });
  });

  it('records a space-scoped constraint', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentRememberTool(fake.service);

    const result = await run(tool, {
      kind: 'constraint',
      text: 'Use tabs in this workline.',
      scope: 'space',
      spaceId: 'space_1',
    });

    expect(result.isError).toBeFalsy();
    expect(fake.remembered[0]?.['scope']).toEqual({ kind: 'space', spaceId: 'space_1' });
  });

  it('requires the target id for ticket, thread and space scopes', async () => {
    const fake = new FakeService();
    const tool = new SuperAgentRememberTool(fake.service);

    const ticket = await run(tool, {
      kind: 'constraint',
      text: 'Only this ticket.',
      scope: 'ticket',
    });
    const thread = await run(tool, {
      kind: 'constraint',
      text: 'Only this thread.',
      scope: 'thread',
    });
    const space = await run(tool, {
      kind: 'constraint',
      text: 'Only this space.',
      scope: 'space',
    });

    expect(ticket.isError).toBe(true);
    expect(thread.isError).toBe(true);
    expect(space.isError).toBe(true);
    expect(fake.remembered).toHaveLength(0);
  });
});
