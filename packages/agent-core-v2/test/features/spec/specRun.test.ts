import { describe, expect, it, mock } from 'bun:test';

import type { IConfigService } from '#/app/config/config';
import type { IEventBus } from '#/app/event/eventBus';
import type { ILogService } from '#/_base/log/log';
import type { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { IAgentLoopService } from '#/agent/loop/loop';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IAgentStateService } from '#/agent/state/agentState';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { IAgentSpecService, SpecData } from '#/features/spec/spec';
import { AgentSpecRunService } from '#/features/spec/run/specRunService';
import { specRunKey } from '#/features/spec/run/specRunOps';
import type { ISpecVerifierService, SpecVerificationResult } from '#/features/spec/run/specVerifier';
import { buildSpecVerificationPrompt } from '#/features/spec/run/specVerificationPrompt';
import { idsFromMarkdown, missingIds } from '#/features/spec/run/specVerifierService';
import { specRevisionSha256 } from '#/features/spec/specRevision';
import type { IEventDispatcher } from '#/state/eventDispatcher';

function contentText(
  content: readonly { readonly text?: string }[] | undefined,
): string {
  if (content === undefined) return '';
  return content.map((part) => part.text ?? '').join('');
}

const SPEC_ID = 'spec-1';
const TASKS = `# tasks

### T1.1 Implement it

- Covers: R1
- Acceptance:
  - Verify: \`bun test\`
  - Pass: exit code 0
  - Evidence: test output
  - Report: T1.1
`;

function makeSpec(): SpecData {
  return {
    id: SPEC_ID,
    dir: '/ws/specs/spec-1',
    files: {
      'requirements.md': '# Requirements\n\n### R1 — It works\n',
      'design.md': '# Design\n',
      'tasks.md': TASKS,
    },
    progress: '',
    missing: [],
    complete: true,
    stage: 'implement',
  };
}

function passed(): SpecVerificationResult {
  return {
    status: 'passed',
    ok: true,
    reason: 'all items evidenced',
    items: [
      { id: 'R1', kind: 'requirement', ok: true, evidence: 'bun test: 0' },
      { id: 'T1.1', kind: 'task', ok: true, evidence: 'bun test: 0' },
    ],
    checks: [{ command: 'bun test', exitCode: 0, summary: 'ok' }],
    unverifiable: [],
    report: '# report\n',
  };
}

function makeRun(options: {
  readonly result?: SpecVerificationResult;
  readonly verifierThrows?: boolean;
  readonly contractIntact?: boolean;
  readonly status?: SpecData;
  readonly maxVerifierErrors?: number;
}) {
  const spec = makeSpec();
  const state = {
    phase: 'implementing' as const,
    specId: SPEC_ID,
    revisionSha256: specRevisionSha256(spec.files),
    round: 0,
    turns: 1,
    verifierErrors: 0,
  };
  const events: unknown[] = [];
  const verification: unknown[] = [];
  const submitted: unknown[] = [];
  const exit = mock();
  const agentState = {
    get: (key: unknown) => (key === specRunKey ? state : { active: true, id: SPEC_ID }),
    contributeState: () => {},
  } as unknown as IAgentStateService;
  const dispatcher = {
    dispatch: (event: unknown) => {
      events.push(event);
      return Promise.resolve();
    },
    hooks: {
      onDidRestore: {
        register: () => ({ dispose: () => {} }),
      },
    },
  } as unknown as IEventDispatcher;
  const handlers = new Map<string, (event: unknown) => void>();
  const eventBus = {
    subscribe: (cls: { readonly type: string }, handler: (event: unknown) => void) => {
      handlers.set(cls.type, handler);
      return { dispose: () => {} };
    },
  } as unknown as IEventBus;
  const specService = {
    _serviceBrand: undefined,
    status: () => Promise.resolve(options.status ?? spec),
    assertContractIntact: () => Promise.resolve(options.contractIntact ?? true),
    recordVerification: (input: unknown) => {
      verification.push(input);
      return Promise.resolve();
    },
    exit,
  } as unknown as IAgentSpecService;
  const verifier = {
    _serviceBrand: undefined,
    verify: () => {
      if (options.verifierThrows === true) return Promise.reject(new Error('verifier down'));
      return Promise.resolve(options.result ?? passed());
    },
  } as ISpecVerifierService;
  const loop = {
    snapshot: () => ({ state: 'idle', hasPendingRequests: false }),
    submit: (message: unknown) => {
      submitted.push(message);
      return { id: 'prompt-1' };
    },
    promptHandle: () => undefined,
  } as unknown as IAgentLoopService;
  const config = {
    get: (domain: string) =>
      domain === 'spec.run'
        ? { maxConsecutiveVerifierErrors: options.maxVerifierErrors ?? 3 }
        : undefined,
  } as unknown as IConfigService;
  const log = { debug: () => {}, warn: () => {} } as unknown as ILogService;
  const reminder = { register: () => ({ dispose: () => {} }) } as unknown as IAgentReminderService;
  const context = { get: () => [] } as unknown as IAgentContextMemoryService;
  const scope = { agentId: 'main' } as IAgentScopeContext;
  const service = new AgentSpecRunService(
    specService,
    loop,
    agentState,
    dispatcher,
    eventBus,
    scope,
    verifier,
    config,
    log,
    reminder,
    context,
  );
  return { service, events, verification, submitted, exit, state, spec, handlers };
}

describe('AgentSpecRunService recovery', () => {
  it('resumes an implementing run after restore', async () => {
    const { service, submitted } = makeRun({});

    (service as unknown as { recover: () => void }).recover();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(submitted).toHaveLength(1);
  });

  it('re-drives a verifying run after restore', async () => {
    const { service, events, submitted, state } = makeRun({});
    (state as { phase: string }).phase = 'verifying';

    (service as unknown as { recover: () => void }).recover();
    (state as { phase: string }).phase = 'implementing';
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.some((event) => (event as { type: string }).type === 'spec_run.recovered')).toBe(true);
    expect(submitted).toHaveLength(1);
  });

  it('cancels the run when the session is forked', async () => {
    const { events, exit, handlers } = makeRun({});

    handlers.get('forked')?.({ agentId: 'main' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.some((event) => (event as { type: string }).type === 'spec_run.cancelled')).toBe(true);
    expect(exit).toHaveBeenCalled();
  });
});

describe('SpecVerifierService coverage', () => {
  it('detects a verdict that omits a requirement or task', () => {
    const markdown = '# Requirements\n\n### R1 — One\n\n### R2 — Two\n';
    expect(missingIds(markdown, 'R', [{ id: 'R1' }])).toEqual(['R2']);
    expect(missingIds(markdown, 'R', [{ id: 'R1' }, { id: 'R2' }])).toEqual([]);
    expect(missingIds(markdown, 'R', [{ id: ' r1 ' }])).toEqual(['R2']);
    expect(idsFromMarkdown(markdown, 'R')).toEqual(['R1', 'R2']);
  });

  it('lists the expected ids in the verifier prompt', () => {
    const prompt = buildSpecVerificationPrompt({
      spec: makeSpec(),
      round: 1,
      acceptanceReport: 'T1: done',
      requirementIds: ['R1'],
      taskIds: ['T1'],
    });

    expect(prompt).toContain('Requirements: R1');
    expect(prompt).toContain('Tasks: T1');
    expect(prompt).toContain('Use these exact ids');
  });
});

describe('AgentSpecRunService continuation', () => {
  it('submits a spec-goal prompt while implementing', async () => {
    const { service, submitted } = makeRun({});

    service.ensureContinuation();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(submitted).toHaveLength(1);
    const message = submitted[0] as { content?: { type: string; text?: string }[] };
    const text = contentText(message.content);
    expect(text).toContain('/ws/specs/spec-1');
    expect(text).toContain('SpecSubmitForReview');
  });
});

describe('AgentSpecRunService.submitForReview', () => {
  it('completes the run when verification passes', async () => {
    const { service, events, verification, exit } = makeRun({});

    const result = await service.submitForReview('T1.1: bun test, exit 0, output ok');

    expect(result.ok).toBe(true);
    expect(verification).toHaveLength(1);
    expect(events.some((event) => (event as { type: string }).type === 'spec_run.completed')).toBe(true);
    expect(exit).toHaveBeenCalled();
  });

  it('returns findings when verification fails', async () => {
    const failed = passed();
    const { service: failingService, events, exit } = makeRun({
      result: { ...failed, ok: false, status: 'failed', reason: 'R1 missing', items: [{ id: 'R1', kind: 'requirement', ok: false, evidence: 'missing', missing: 'no test' }] },
    });

    const submitted = await failingService.submitForReview('T1.1: bun test');

    expect(submitted.ok).toBe(false);
    expect(submitted.output).toContain('R1');
    expect(events.some((event) => (event as { type: string }).type === 'spec_run.completed')).toBe(false);
    expect(exit).not.toHaveBeenCalled();
  });

  it('rejects a report that omits a task id', async () => {
    const { service, events } = makeRun({});

    const result = await service.submitForReview('no task ids here');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('T1.1');
    expect(events).toHaveLength(0);
  });

  it('blocks when the frozen contract changed', async () => {
    const { service, events, exit } = makeRun({ contractIntact: false });

    const result = await service.submitForReview('T1.1: bun test');

    expect(result.ok).toBe(false);
    expect(events.some((event) => (event as { type: string }).type === 'spec_run.blocked')).toBe(true);
    expect(exit).toHaveBeenCalled();
  });

  it('returns to implementing when the verifier fails under the error threshold', async () => {
    const { service, events, exit } = makeRun({ verifierThrows: true });

    const result = await service.submitForReview('T1.1: bun test');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('still implementing');
    expect(events.some((event) => (event as { type: string }).type === 'spec_run.blocked')).toBe(false);
    expect(exit).not.toHaveBeenCalled();
  });

  it('blocks when verifier failures reach the threshold', async () => {
    const { service, events, exit } = makeRun({ verifierThrows: true, maxVerifierErrors: 1 });

    const result = await service.submitForReview('T1.1: bun test');

    expect(result.ok).toBe(false);
    expect(events.some((event) => (event as { type: string }).type === 'spec_run.blocked')).toBe(true);
    expect(exit).toHaveBeenCalled();
  });
});