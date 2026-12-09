import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import type { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { IDraftReviewService } from '#/features/draftReview/draftReview';
import { IAgentSpecService, type SpecData } from '#/features/spec/spec';
import { ExitSpecModeTool } from '#/features/spec/tools/exit-spec-mode/exitSpecModeTool';
import type { ToolExecution, ToolResult } from '#/tool/toolContract';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';

const SPEC_DIR = '/ws/specs/spec-1';
const REQUIRED = ['requirements.md', 'design.md', 'tasks.md'] as const;

const VALID_TASKS = `# tasks

### T1.1 Implement the change

- Covers: R1
- Acceptance:
  - Verify: \`bun test\`
  - Pass: exit code 0
  - Evidence: test output
  - Report: section T1.1
`;

function completeSpec(contents: Partial<Record<(typeof REQUIRED)[number], string>> = {}): SpecData {
  const files: Record<string, string> = {};
  const missing: SpecData['missing'][number][] = [];
  for (const name of REQUIRED) {
    const content = contents[name] ?? (name === 'tasks.md' ? VALID_TASKS : `# ${name}`);
    files[name] = content;
    if (content.trim().length === 0) missing.push(name);
  }
  return {
    id: 'spec-1',
    dir: SPEC_DIR,
    files,
    missing,
    complete: missing.length === 0,
    stage: 'implement',
    progress: '',
  };
}

function permissionMode(mode: IAgentPermissionModeService['mode']): IAgentPermissionModeService {
  return {
    _serviceBrand: undefined,
    mode,
    setMode: () => {},
    setModeAndBroadcast: () => {},
    onDidChangeMode: () => ({ dispose: () => {} }),
  };
}

interface SpecStubOptions {
  readonly status?: SpecData | null;
  readonly readText?: ReturnType<typeof mock>;
}

function specService({ status = completeSpec(), readText }: SpecStubOptions = {}): {
  readonly service: IAgentSpecService;
  readonly exit: ReturnType<typeof mock>;
  readonly recordRevision: ReturnType<typeof mock>;
} {
  const exit = mock();
  const recordRevision = mock(() => Promise.resolve());
  const service: IAgentSpecService = {
    _serviceBrand: undefined,
    enter: mock(() => Promise.resolve()),
    cancel: mock(),
    exit,
    clear: mock(() => Promise.resolve()),
    recordRevision,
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
    activeSpecDir: () => (status === null ? null : status.dir),
  };
  void readText;
  return { service, exit, recordRevision };
}

function toolFor(options: {
  readonly mode?: IAgentPermissionModeService['mode'];
  readonly spec?: SpecStubOptions;
  readonly records: TelemetryRecord[];
  readonly draftReview?: IDraftReviewService;
}): {
  readonly tool: ExitSpecModeTool;
  readonly exit: ReturnType<typeof mock>;
  readonly recordRevision: ReturnType<typeof mock>;
  readonly readText: ReturnType<typeof mock>;
} {
  const readText = options.spec?.readText ?? mock((path: string) => Promise.resolve(`# ${path}`));
  const { service, exit, recordRevision } = specService({ ...options.spec, readText });
  const tool = new ExitSpecModeTool(
    service,
    permissionMode(options.mode ?? 'manual'),
    recordingTelemetry(options.records),
    options.draftReview ?? {
      _serviceBrand: undefined,
      review: () => Promise.resolve({ ok: true, summary: 'ready', findings: [], checked: [] }),
    },
  );
  return { tool, exit, recordRevision, readText };
}

async function runTool(tool: ExitSpecModeTool): Promise<ToolResult> {
  const execution: ToolExecution = await tool.resolveExecution({});
  if ('isError' in execution && execution.isError === true) {
    throw new Error('expected a runnable execution');
  }
  return execution.execute({
    turnId: 0,
    toolCallId: 'call_exit_spec_mode',
    signal: new AbortController().signal,
  });
}

function eventsNamed(records: TelemetryRecord[], name: string): TelemetryRecord[] {
  return records.filter((record) => record.event === name);
}

describe('ExitSpecModeTool telemetry and read cost', () => {
  let records: TelemetryRecord[];

  beforeEach(() => {
    records = [];
  });

  afterEach(() => {
    mock.restore();
  });

  it('emits exactly one spec_submitted per exit', async () => {
    const { tool } = toolFor({ records });

    await runTool(tool);

    expect(eventsNamed(records, 'spec_submitted')).toHaveLength(1);
  });

  it('reports the number of documents with content', async () => {
    const { tool } = toolFor({
      records,
      spec: { status: completeSpec({ 'requirements.md': '# Requirements' }) },
    });

    await runTool(tool);

    expect(eventsNamed(records, 'spec_submitted')[0]?.properties?.['file_count']).toBe(3);
  });

  it('emits no submission when a required document is empty', async () => {
    const { tool, exit } = toolFor({
      records,
      spec: { status: completeSpec({ 'design.md': '  \n ' }) },
    });

    const result = await runTool(tool);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('design.md');
    expect(eventsNamed(records, 'spec_submitted')).toHaveLength(0);
    expect(exit).not.toHaveBeenCalled();
  });

  it('does not report an auto-approved spec as approved', async () => {
    const { tool } = toolFor({ records, mode: 'auto' });

    await runTool(tool);

    const outcomes = eventsNamed(records, 'spec_resolved').map(
      (record) => record.properties?.['outcome'],
    );
    expect(outcomes).toEqual(['approved_without_review']);
    expect(outcomes).not.toContain('approved');
  });

  it('reports a reviewed spec as approved', async () => {
    const { tool } = toolFor({ records, mode: 'manual' });

    await runTool(tool);

    expect(eventsNamed(records, 'spec_resolved')[0]?.properties?.['outcome']).toBe('approved');
  });

  it('reports that the spec-goal run started on the reviewed path', async () => {
    const { tool } = toolFor({ records, mode: 'manual' });

    const result = await runTool(tool);

    expect(result.output).toContain('Spec approved');
    expect(result.output).toContain('spec-goal run started');
  });

  it('reports that the spec-goal run started on the auto path', async () => {
    const { tool } = toolFor({ records, mode: 'auto' });

    const result = await runTool(tool);

    expect(result.output).toContain('without user review');
    expect(result.output).toContain('continues automatically');
  });
  it('rejects tasks.md that do not meet the acceptance format', async () => {
    const { tool, exit, recordRevision } = toolFor({
      records,
      spec: {
        status: completeSpec({
          'tasks.md': '# tasks\n\n### T1.1 Work\n\n- Covers: R1\n',
        }),
      },
    });

    const result = await runTool(tool);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('T1.1');
    expect(result.output).toContain('Verify:');
    expect(recordRevision).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it('rejects a requirement that no task covers', async () => {
    const { tool, exit } = toolFor({
      records,
      spec: {
        status: completeSpec({
          'requirements.md': '# Requirements\n\n### R1 — One\n\n### R2 — Two\n',
        }),
      },
    });

    const result = await runTool(tool);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('R2');
    expect(exit).not.toHaveBeenCalled();
  });

  it('blocks on a blocking preflight finding', async () => {
    const { tool, exit } = toolFor({
      records,
      draftReview: {
        _serviceBrand: undefined,
        review: () =>
          Promise.resolve({
            ok: false,
            summary: 'not ready',
            findings: [
              {
                severity: 'blocking' as const,
                area: 'tasks' as const,
                finding: 'T1 has no evidence',
                requiredFix: 'add evidence',
              },
            ],
            checked: [],
          }),
      },
    });

    const result = await runTool(tool);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('T1 has no evidence');
    expect(result.output).toContain('add evidence');
    expect(exit).not.toHaveBeenCalled();
  });

  it('forwards the resolve signal to the preflight reviewer', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const { tool } = toolFor({
      records,
      draftReview: {
        _serviceBrand: undefined,
        review: (request) => {
          seen = request.signal;
          return Promise.resolve({ ok: true, summary: 'ready', findings: [], checked: [] });
        },
      },
    });

    await tool.resolveExecution({}, { signal: controller.signal });

    expect(seen).toBe(controller.signal);
  });

  it('fails closed when the preflight reviewer is unavailable', async () => {
    const { tool, exit } = toolFor({
      records,
      draftReview: {
        _serviceBrand: undefined,
        review: () => Promise.reject(new Error('reviewer down')),
      },
    });

    const result = await runTool(tool);

    expect(result.isError).toBe(true);
    expect(result.output).toContain('reviewer down');
    expect(exit).not.toHaveBeenCalled();
  });
});
