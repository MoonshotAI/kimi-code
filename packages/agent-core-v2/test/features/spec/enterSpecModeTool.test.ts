import { describe, expect, it, mock } from 'bun:test';

import type { ExclusiveReviewMode, IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import {
  SPEC_PROGRESS_FILE,
  SPEC_REQUIRED_FILES,
  type IAgentSpecService,
  type SpecData,
} from '#/features/spec/spec';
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

function mutex(spec: IAgentSpecService): IAgentModeMutexService {
  let active: ExclusiveReviewMode | null = null;
  return {
    _serviceBrand: undefined,
    activeMode: () => active,
    activeModes: () => (active === null ? [] : [active]),
    switchTo: async (target) => {
      if (target === 'spec') await spec.enter();
      active = target;
    },
    leave: () => {
      active = null;
      return Promise.resolve();
    },
  };
}

function specService(): IAgentSpecService {
  let active: SpecData | null = null;
  return {
    _serviceBrand: undefined,
    enter: mock(() => {
      active = specData();
      return Promise.resolve();
    }),
    cancel: mock(() => {
      active = null;
    }),
    exit: mock(() => {
      active = null;
    }),
    clear: mock(() => Promise.resolve()),
    recordRevision: mock(() => Promise.resolve()),
    recordPreflight: mock(() => Promise.resolve()),
    recordVerification: mock(() => Promise.resolve()),
    status: mock(() => Promise.resolve(active)),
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
    activeSpecDir: () => active?.dir ?? null,
  };
}

async function enterSpecMode(): Promise<ToolResult> {
  const spec = specService();
  const tool = new EnterSpecModeTool(spec, mutex(spec), recordingTelemetry([], {}));
  const execution = await tool.resolveExecution({});
  if (execution.isError === true) throw new Error('expected a runnable execution');
  return execution.execute({
    turnId: 0,
    toolCallId: 'call_enter_spec_mode',
    signal: new AbortController().signal,
  });
}

function outputOf(result: ToolResult): string {
  return typeof result.output === 'string' ? result.output : '';
}

describe('EnterSpecModeTool — guidance text', () => {
  it('states the directory-wide write rule instead of a fixed file list', async () => {
    const output = outputOf(await enterSpecMode());

    expect(output).toContain('restricted to the spec directory');
    expect(output).not.toContain('Only these files may be written');
    expect(output).not.toContain('Every other write is rejected');
  });

  it('names the three documents and the progress file with its explicit-request condition', async () => {
    const output = outputOf(await enterSpecMode());

    for (const name of SPEC_REQUIRED_FILES) expect(output).toContain(name);

    const progressLine = output.split('\n').find((line) => line.includes(SPEC_PROGRESS_FILE));
    expect(progressLine).toBeDefined();
    expect(progressLine).toContain('explicitly');
  });

  it('names the spec directory path', async () => {
    const output = outputOf(await enterSpecMode());

    expect(output).toContain(SPEC_DIR);
  });

  it('warns that writes outside the spec directory are rejected', async () => {
    const output = outputOf(await enterSpecMode());

    expect(output).toContain('every write outside it is rejected');
  });
});
