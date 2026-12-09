import { describe, expect, it, mock } from 'bun:test';

import type { IAgentModeMutexService, ExclusiveReviewMode } from '#/agent/modeMutex/modeMutex';
import { IAgentPlanService, type PlanData } from '#/features/plan/plan';
import { IAgentSpecService, type SpecData } from '#/features/spec/spec';
import { EnterSpecModeTool } from '#/features/spec/tools/enter-spec-mode/enterSpecModeTool';
import type { ToolResult } from '#/tool/toolContract';

import { recordingTelemetry } from '../../app/telemetry/stubs';

const SPEC_DIR = '/ws/specs/spec-1';

function specData(): SpecData {
  return {
    id: 'spec-1',
    dir: SPEC_DIR,
    files: { 'requirements.md': '# r', 'design.md': '# d', 'tasks.md': '# t' },
    missing: [],
    complete: true,
    stage: 'implement',
    progress: '',
  };
}

function mutex(): {
  readonly service: IAgentModeMutexService;
  readonly switchTo: ReturnType<typeof mock>;
  readonly leave: ReturnType<typeof mock>;
  active: ExclusiveReviewMode | null;
} {
  const holder = {
    active: null as ExclusiveReviewMode | null,
    switchTo: mock((target: ExclusiveReviewMode) => {
      holder.active = target;
      return Promise.resolve();
    }),
    leave: mock(() => {
      holder.active = null;
      return Promise.resolve();
    }),
  };
  const service: IAgentModeMutexService = {
    _serviceBrand: undefined,
    activeMode: () => holder.active,
    activeModes: () => (holder.active === null ? [] : [holder.active]),
    switchTo: holder.switchTo as unknown as IAgentModeMutexService['switchTo'],
    leave: holder.leave as unknown as IAgentModeMutexService['leave'],
  };
  return {
    service,
    switchTo: holder.switchTo,
    leave: holder.leave,
    get active() {
      return holder.active;
    },
    set active(mode: ExclusiveReviewMode | null) {
      holder.active = mode;
    },
  };
}

function specService(status: SpecData | null): IAgentSpecService {
  return {
    _serviceBrand: undefined,
    enter: mock(() => Promise.resolve()),
    cancel: mock(),
    exit: mock(),
    clear: mock(() => Promise.resolve()),
    recordRevision: mock(() => Promise.resolve()),
    recordPreflight: mock(() => Promise.resolve()),
    recordVerification: mock(() => Promise.resolve()),
    status: mock(() => Promise.resolve(status)),
    prepareApproval: mock(() =>
      Promise.resolve({
        id: 'spec-1',
        revisionKey: 'spec/spec-1/v1.md',
        revisionSha256: 'sha',
      }),
    ),
    approve: mock(),
    resume: mock(() => Promise.resolve()),
    discard: mock(() => Promise.resolve()),
    assertContractIntact: mock(() => Promise.resolve(true)),
    activeSpecDir: () => null,
  };
}

function planService(status: PlanData): IAgentPlanService {
  return {
    _serviceBrand: undefined,
    enter: mock(async () => {}),
    cancel: mock(),
    clear: mock(async () => {}),
    exit: mock(),
    recordRevision: mock(async () => {}),
    status: mock(async () => status),
    resolveFile: mock(async () => undefined),
  };
}

async function run(tool: {
  resolveExecution: (a: never) => { execute: () => Promise<ToolResult> };
}) {
  return tool.resolveExecution(undefined as never).execute();
}

describe('EnterSpecModeTool — evicts conflicting modes', () => {
  it('routes entry through the mutex rather than calling spec.enter directly', async () => {
    const m = mutex();
    m.active = 'plan';
    const spec = specService(null);
    const tool = new EnterSpecModeTool(spec, m.service, recordingTelemetry([], {}));

    const result = await run(tool as never);

    expect(m.switchTo).toHaveBeenCalledWith('spec');
    expect(result.isError).toBeFalsy();
  });

  it('names the evicted mode in the output', async () => {
    const m = mutex();
    m.active = 'plan';
    const tool = new EnterSpecModeTool(specService(null), m.service, recordingTelemetry([], {}));

    const result = await run(tool as never);

    expect(result.output).toContain('plan');
  });

  it('does not claim an eviction when nothing was active', async () => {
    const m = mutex();
    const tool = new EnterSpecModeTool(specService(null), m.service, recordingTelemetry([], {}));

    const result = await run(tool as never);

    expect(result.output).not.toContain('Left');
  });

  it('reports failure without evicting when the switch rejects', async () => {
    const m = mutex();
    m.switchTo.mockRejectedValueOnce(new Error('spec directory is not writable'));
    const tool = new EnterSpecModeTool(specService(null), m.service, recordingTelemetry([], {}));

    const result = await run(tool as never);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('spec directory is not writable');
  });
});
