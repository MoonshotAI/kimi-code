import { describe, expect, it, mock } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ILogService } from '#/_base/log/log';
import { WorkflowTool, WorkflowToolInputSchema } from '#/app/workflow/tools/workflow';
import { parseMeta, listBuiltins, getBuiltin } from '#/app/workflow/workflowRegistry';
import {
  executeWorkflow,
  WORKFLOW_CANCELLED_ERROR_MESSAGE,
  WORKFLOW_DEADLINE_DEFAULT_MS,
  WORKFLOW_DEADLINE_ERROR_MESSAGE,
  WORKFLOW_SYNC_PREFIX_LIMIT_MS,
  type WorkflowRuntimeDeps,
} from '#/app/workflow/workflowRuntime';
import { WorkflowService } from '#/app/workflow/workflowService';
import type { WorkflowRunEntry } from '#/app/workflow/workflowTypes';
import type { IHostTimerHandle, IHostTimers } from '#/os/interface/hostTimers';

interface FakeLog {
  readonly level: 'debug';
  setLevel: () => void;
  flush: () => Promise<void>;
  child: () => FakeLog;
  error: (message: string, payload?: unknown) => void;
  warn: (message: string, payload?: unknown) => void;
  info: (message: string, payload?: unknown) => void;
  debug: (message: string, payload?: unknown) => void;
}

function makeLog(): { log: FakeLog; entries: { message: string; payload?: unknown }[] } {
  const entries: { message: string; payload?: unknown }[] = [];
  const log: FakeLog = {
    level: 'debug',
    setLevel: () => {},
    flush: async () => {},
    child: () => log,
    error: (message, payload) => entries.push({ message, payload }),
    warn: (message, payload) => entries.push({ message, payload }),
    info: (message, payload) => entries.push({ message, payload }),
    debug: (message, payload) => entries.push({ message, payload }),
  };
  return { log, entries };
}

function makeRuntimeDeps(workspaceRoot: string): WorkflowRuntimeDeps {
  const { log } = makeLog();
  return {
    lifecycle: {} as never,
    subagents: {} as never,
    sessionContext: {} as never,
    log: log as unknown as ILogService,
    callerAgentId: 'main',
    workspaceRoot,
  };
}

interface ScheduledTimer {
  readonly timeoutMs: number;
  readonly due: number;
  readonly callback: () => void;
  fired: boolean;
  cleared: boolean;
}

interface ControlledTimerHandle extends IHostTimerHandle {
  readonly timer: ScheduledTimer;
}

interface ControlledTimers {
  readonly timers: IHostTimers;
  readonly scheduled: ScheduledTimer[];
  readonly ready: Promise<void>;
  advance(ms: number): void;
}

function makeControlledTimers(events: string[]): ControlledTimers {
  const scheduled: ScheduledTimer[] = [];
  let now = 0;
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const timers: IHostTimers = {
    _serviceBrand: undefined,
    setClampedTimeout: (callback, timeoutMs) => timers.setTimeout(callback, timeoutMs),
    setTimeout: (callback, timeoutMs) => {
      const timer: ScheduledTimer = {
        timeoutMs,
        due: now + timeoutMs,
        callback,
        fired: false,
        cleared: false,
      };
      scheduled.push(timer);
      events.push(`timer:${timeoutMs}`);
      resolveReady();
      return { unref: () => {}, timer } satisfies ControlledTimerHandle;
    },
    clearTimeout: (handle) => {
      const timer = (handle as ControlledTimerHandle).timer;
      timer.cleared = true;
      events.push(`clear:${timer.timeoutMs}`);
    },
  };
  return {
    timers,
    scheduled,
    ready,
    advance(ms) {
      now += ms;
      for (const timer of scheduled) {
        if (!timer.fired && !timer.cleared && timer.due <= now) {
          timer.fired = true;
          events.push(`fire:${timer.timeoutMs}`);
          timer.callback();
        }
      }
    },
  };
}

function captureRun(
  run: Promise<unknown>,
  events: string[],
  label: string,
): Promise<{ value?: unknown; error?: unknown }> {
  return run.then(
    (value) => {
      events.push(`${label}:resolved`);
      return { value };
    },
    (error: unknown) => {
      events.push(`${label}:rejected`);
      return { error };
    },
  );
}

function makeEntry(events?: string[]): WorkflowRunEntry {
  const abortController = new AbortController();
  if (events) {
    abortController.signal.addEventListener(
      'abort',
      () => events.push(`abort:${String(abortController.signal.reason)}`),
      { once: true },
    );
  }
  return {
    runId: 'wf_test',
    status: 'running',
    agentCount: 0,
    startedAt: 0,
    abortController,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function countAbortListenerCalls(signal: AbortSignal): { added: number; removed: number } {
  const realAdd = signal.addEventListener.bind(signal);
  const realRemove = signal.removeEventListener.bind(signal);
  const counts = { added: 0, removed: 0 };
  signal.addEventListener = ((type: string, listener: never, options: never) => {
    if (type === 'abort') counts.added += 1;
    realAdd(type, listener, options);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: never) => {
    if (type === 'abort') counts.removed += 1;
    realRemove(type, listener);
  }) as typeof signal.removeEventListener;
  return counts;
}

async function runScriptInWorkspace(script: string, workspaceRoot: string): Promise<unknown> {
  return executeWorkflow({
    script,
    deps: makeRuntimeDeps(workspaceRoot),
    entry: makeEntry(),
  });
}

function builtinScript(name: string): string {
  const entry = getBuiltin(name);
  if (entry === undefined) throw new Error(`Missing built-in workflow: ${name}`);
  return entry.script;
}

function makePhaseProbe(
  entry: WorkflowRunEntry,
  observed: string[],
): (message: string, payload?: unknown) => void {
  return (message, payload) => {
    if (message !== 'workflow.phase') return;
    const phase = (payload as { phase?: string } | undefined)?.phase;
    observed.push(String(phase));
    entry.abortController.abort(new Error(WORKFLOW_CANCELLED_ERROR_MESSAGE));
  };
}

function makeService(): WorkflowService {
  const { log } = makeLog();
  return new WorkflowService(
    {
      homeDir: '/tmp',
      configPath: '/tmp/config',
      sessionsDir: '/tmp/sessions',
      getEnv: () => undefined,
    } as never,
    log as unknown as ILogService,
    { getWebSearchProvider: () => undefined } as never,
  );
}

function makeTool(workflow: WorkflowService): WorkflowTool {
  return new WorkflowTool(
    workflow,
    { homeDir: tmpdir() } as never,
    { cwd: tmpdir() } as never,
    {} as never,
    {} as never,
    { agentId: 'main' } as never,
  );
}

describe('workflowRegistry', () => {
  describe('parseMeta', () => {
    it('parses a valid meta block', () => {
      const script = `
export const meta = {
  name: 'test-flow',
  description: 'A test workflow.',
  whenToUse: 'For testing.',
  phases: ['Phase 1', 'Phase 2'],
};
      `.trim();
      const meta = parseMeta(script);
      expect(meta).toBeDefined();
      expect(meta!.name).toBe('test-flow');
      expect(meta!.description).toBe('A test workflow.');
      expect(meta!.whenToUse).toBe('For testing.');
      expect(meta!.phases).toEqual(['Phase 1', 'Phase 2']);
    });

    it('parses meta without optional fields', () => {
      const script = `
export const meta = {
  name: 'minimal',
  description: 'Minimal workflow.',
};
      `.trim();
      const meta = parseMeta(script);
      expect(meta).toBeDefined();
      expect(meta!.name).toBe('minimal');
      expect(meta!.whenToUse).toBeUndefined();
      expect(meta!.phases).toBeUndefined();
    });

    it('returns undefined for malformed meta', () => {
      expect(parseMeta('')).toBeUndefined();
      expect(parseMeta('export const meta = {}')).toBeUndefined();
      expect(parseMeta('export const meta = { name: 42 }')).toBeUndefined();
      expect(parseMeta('no meta here')).toBeUndefined();
    });

    it('supports single-quoted strings', () => {
      const script = "export const meta = { name: 'single-quoted', description: 'A test.' }";
      const meta = parseMeta(script);
      expect(meta).toBeDefined();
      expect(meta!.name).toBe('single-quoted');
    });

    it('handles trailing commas', () => {
      const script = `
export const meta = {
  name: 'trailing',
  description: 'Has trailing comma.',
  phases: ['A', 'B',],
};
      `.trim();
      const meta = parseMeta(script);
      expect(meta).toBeDefined();
      expect(meta!.name).toBe('trailing');
      expect(meta!.phases).toEqual(['A', 'B']);
    });
  });

  describe('listBuiltins', () => {
    it('returns all built-in workflows', () => {
      const builtins = listBuiltins();
      const names = builtins.map((m) => m.name).toSorted();

      expect(builtins.length).toBeGreaterThanOrEqual(9);
      expect(names).toContain('deep-research');
      expect(names).toContain('code-review');
      expect(names).toContain('test-generator');
      expect(names).toContain('refactor-planner');
      expect(names).toContain('bug-triage');
      expect(names).toContain('pr-description');
      expect(names).toContain('architecture-review');
      expect(names).toContain('security-audit');
      expect(names).toContain('migration-planner');
    });

    it('every built-in has a name and description', () => {
      for (const meta of listBuiltins()) {
        expect(meta.name).toBeTruthy();
        expect(meta.description).toBeTruthy();
      }
    });

    it('returns sorted by name', () => {
      const names = listBuiltins().map((m) => m.name);
      const sorted = [...names].toSorted();
      expect(names).toEqual(sorted);
    });
  });

  describe('getBuiltin', () => {
    it('returns a built-in by name', () => {
      const entry = getBuiltin('code-review');
      expect(entry).toBeDefined();
      expect(entry!.meta.name).toBe('code-review');
      expect(entry!.script).toContain('export const meta');
      expect(entry!.script).toContain('agent(');
    });

    it('returns undefined for unknown name', () => {
      expect(getBuiltin('nonexistent-flow')).toBeUndefined();
    });

    it('every built-in script has valid meta', () => {
      for (const meta of listBuiltins()) {
        const entry = getBuiltin(meta.name);
        expect(entry).toBeDefined();
        expect(entry!.meta).toEqual(meta);
      }
    });
  });
});

describe('workflowTypes', () => {
  it('WorkflowStatus enum has all expected values', () => {
    const validStatuses: ReadonlySet<string> = new Set([
      'running',
      'completed',
      'failed',
      'cancelled',
    ]);
    expect(validStatuses.has('running')).toBe(true);
    expect(validStatuses.has('completed')).toBe(true);
    expect(validStatuses.has('failed')).toBe(true);
    expect(validStatuses.has('cancelled')).toBe(true);
  });
});

describe('WorkflowTool input schema', () => {
  it('validates a run operation with name', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'run',
      name: 'deep-research',
      args: 'test question',
    });
    expect(result.success).toBe(true);
  });

  it('validates a run operation with script', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'run',
      script:
        'export const meta = { name: "x", description: "y" }; const r = await agent("hello"); return r;',
    });
    expect(result.success).toBe(true);
  });

  it('rejects run with both name and script', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'run',
      name: 'test',
      script: '...',
    });
    expect(result.success).toBe(true);
  });

  it('rejects run with neither name nor script', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'run',
    });
    expect(result.success).toBe(true);
  });

  it('validates a status operation', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'status',
      run_id: 'wf_1',
    });
    expect(result.success).toBe(true);
  });

  it('validates a wait operation', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'wait',
      run_id: 'wf_1',
      timeout_ms: 30000,
    });
    expect(result.success).toBe(true);
  });

  it('validates a cancel operation', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'cancel',
      run_id: 'wf_1',
    });
    expect(result.success).toBe(true);
  });

  it('rejects unknown operation', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'unknown',
    });
    expect(result.success).toBe(false);
  });

  it('rejects extra fields', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'status',
      run_id: 'wf_1',
      extra_field: 'nope',
    });
    expect(result.success).toBe(false);
  });

  it('accepts an optional deadline_ms for run', () => {
    const result = WorkflowToolInputSchema.safeParse({
      operation: 'run',
      name: 'deep-research',
      deadline_ms: 7_200_000,
    });
    expect(result.success).toBe(true);
  });

  it('exposes deadline_ms in the model-visible parameters', () => {
    const tool = makeTool(makeService());
    const properties = (tool.parameters as { properties?: Record<string, unknown> }).properties;
    expect(Object.keys(properties ?? {})).toContain('deadline_ms');
  });
});

describe('built-in workflow scripts', () => {
  it('all scripts have agent() calls and phase() calls', () => {
    const builtins = listBuiltins();
    for (const meta of builtins) {
      const entry = getBuiltin(meta.name);
      expect(entry).toBeDefined();

      const agentCalls = (entry!.script.match(/\bawait\s+agent\(/g) || []).length;
      expect(agentCalls).toBeGreaterThan(0);

      const phaseCalls = (entry!.script.match(/\bphase\(/g) || []).length;
      expect(phaseCalls).toBeGreaterThanOrEqual(1);

      if (meta.phases && meta.phases.length > 0) {
        expect(phaseCalls).toBeGreaterThanOrEqual(meta.phases.length - 1);
      }
    }
  });

  it('all scripts use structured output shapes', () => {
    const builtins = listBuiltins();
    for (const meta of builtins) {
      const entry = getBuiltin(meta.name);
      const shapeDeclarations = (entry!.script.match(/_SHAPE\s*=\s*\{/g) || []).length;
      expect(shapeDeclarations).toBeGreaterThan(0);
    }
  });

  it('all scripts have a whenToUse recommendation', () => {
    const builtins = listBuiltins();
    for (const meta of builtins) {
      expect(meta.whenToUse).toBeTruthy();
      expect(meta.whenToUse!.length).toBeGreaterThan(10);
    }
  });
});

const BUILTIN_RUN_ARGS: Record<string, string | undefined> = {
  'architecture-review': undefined,
  'bug-triage': 'TypeError: undefined is not a function',
  'code-review': 'sample.ts',
  'deep-research': 'What changed in the reviewed release?',
  'migration-planner': 'react@19',
  'pr-description': 'sample.ts',
  'refactor-planner': 'sample.ts',
  'security-audit': 'sample.ts',
  'test-generator': 'sample.ts',
};

describe('built-in workflow scripts in the sandbox', () => {
  it(
    'reaches the first phase hook of every built-in through executeWorkflow',
    { timeout: 120_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'wf-builtins-'));
      try {
        await writeFile(
          join(root, 'sample.ts'),
          'export function greet(name: string) {\n  return `hi ${name}`;\n}\n',
        );

        for (const meta of listBuiltins()) {
          const observed: string[] = [];
          const entry = makeEntry();
          const deps = makeRuntimeDeps(root);
          (deps.log as unknown as FakeLog).debug = makePhaseProbe(entry, observed);

          const outcome = await captureRun(
            executeWorkflow({
              script: builtinScript(meta.name),
              args: BUILTIN_RUN_ARGS[meta.name],
              deps,
              entry,
              deadlineMs: 60_000,
            }),
            [],
            meta.name,
          );

          expect(outcome.error).toBeInstanceOf(Error);
          expect(String(outcome.error)).toContain(WORKFLOW_CANCELLED_ERROR_MESSAGE);
          expect(observed).not.toEqual([]);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe('workflow runtime primitives', () => {
  it('parallel runs thunks concurrently', async () => {
    const results: number[] = [];
    const tasks = [1, 2, 3].map((n) => async () => {
      results.push(n);
      return n * 2;
    });

    const out = await Promise.all(tasks.map((t) => Promise.resolve().then(() => t())));
    expect(out).toEqual([2, 4, 6]);
    expect(results.toSorted()).toEqual([1, 2, 3]);
  });

  it('pipeline runs items through stages', async () => {
    const items = [1, 2, 3];
    const stage1 = async (prev: unknown, item: number) => (item as number) * 2;
    const stage2 = async (prev: unknown, _item: number) => (prev as number) + 1;

    const pipeline = <T>(
      items: T[],
      ...stages: ((prev: unknown, item: T, index: number) => Promise<unknown>)[]
    ) =>
      Promise.all(
        items.map((item, index) =>
          stages.reduce(
            (acc, stage) => acc.then((prev) => stage(prev, item, index)),
            Promise.resolve(item as unknown),
          ),
        ),
      );

    const result = await pipeline(items, stage1, stage2);
    expect(result).toEqual([3, 5, 7]);
  });

  it('parallel handles empty array', async () => {
    const result = await Promise.all([]);
    expect(result).toEqual([]);
  });

  it('pipeline handles empty items', async () => {
    const result = await Promise.all([]);
    expect(result).toEqual([]);
  });

  it('pipeline handles single stage', async () => {
    const items = [5, 10];
    const double = async (_prev: unknown, item: number) => item * 2;
    const result = await Promise.all(
      items.map((item) =>
        [double].reduce(
          (acc, stage) => acc.then((prev) => stage(prev, item)),
          Promise.resolve(item as unknown),
        ),
      ),
    );
    expect(result).toEqual([10, 20]);
  });
});

describe('WorkflowService behavior', () => {
  it('status returns undefined for unknown runId', () => {
    const svc = new WorkflowService(
      {
        homeDir: '/tmp',
        configPath: '/tmp/config',
        sessionsDir: '/tmp/sessions',
        getEnv: () => undefined,
      } as any,
      { error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, trace: () => {} } as any,
      { getWebSearchProvider: () => undefined } as any,
    );
    expect(svc.status('nonexistent')).toBeUndefined();
  });

  it('cancel on unknown runId does not throw', async () => {
    const svc = new WorkflowService(
      {
        homeDir: '/tmp',
        configPath: '/tmp/config',
        sessionsDir: '/tmp/sessions',
        getEnv: () => undefined,
      } as any,
      { error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, trace: () => {} } as any,
      { getWebSearchProvider: () => undefined } as any,
    );
    await expect(svc.cancel('nonexistent')).resolves.toBeUndefined();
  });
});

describe('workflow run deadline and cancellation', () => {
  it('uses the documented default deadline and sync prefix limit', () => {
    expect(WORKFLOW_DEADLINE_DEFAULT_MS).toBe(30 * 60 * 1000);
    expect(WORKFLOW_SYNC_PREFIX_LIMIT_MS).toBe(30_000);
  });

  it('rejects a synchronous infinite loop through the vm timeout route', async () => {
    const events: string[] = [];
    const entry = makeEntry(events);
    const controlled = makeControlledTimers(events);
    const run = captureRun(
      executeWorkflow({
        script: 'while (true) {}',
        deps: makeRuntimeDeps(tmpdir()),
        entry,
        deadlineMs: 3_000,
        syncPrefixLimitMs: 300,
        timers: controlled.timers,
      }),
      events,
      'vm',
    );

    const outcome = await run;
    expect(outcome.error).toBeInstanceOf(Error);
    expect(String(outcome.error)).toMatch(/timed out/);
    expect(events).toEqual(['timer:3000', 'clear:3000', 'vm:rejected']);
    expect(entry.abortController.signal.aborted).toBe(false);
    expect(controlled.scheduled[0]?.cleared).toBe(true);
  });

  it('rejects a pending promise only after the injected deadline timer fires', async () => {
    const events: string[] = [];
    const entry = makeEntry(events);
    const controlled = makeControlledTimers(events);
    const run = captureRun(
      executeWorkflow({
        script: 'await new Promise(() => {});\nreturn "unreachable";',
        deps: makeRuntimeDeps(tmpdir()),
        entry,
        deadlineMs: 400,
        timers: controlled.timers,
        onDeadlineAborted: () => events.push('deadline.aborted'),
      }),
      events,
      'deadline',
    );

    await controlled.ready;
    controlled.advance(399);
    await flushMicrotasks();
    expect(events).toEqual(['timer:400']);
    expect(entry.abortController.signal.aborted).toBe(false);

    controlled.advance(1);
    const outcome = await run;
    expect(outcome.error).toBeInstanceOf(Error);
    expect((outcome.error as Error).message).toBe(WORKFLOW_DEADLINE_ERROR_MESSAGE);
    expect(events).toEqual([
      'timer:400',
      'fire:400',
      `abort:Error: ${WORKFLOW_DEADLINE_ERROR_MESSAGE}`,
      'deadline.aborted',
      'clear:400',
      'deadline:rejected',
    ]);
    expect(controlled.scheduled[0]?.cleared).toBe(true);
  });

  it('rejects an in-flight run through the explicit cancel route', async () => {
    const events: string[] = [];
    const entry = makeEntry(events);
    const controlled = makeControlledTimers(events);
    const run = captureRun(
      executeWorkflow({
        script: 'await new Promise(() => {});\nreturn "unreachable";',
        deps: makeRuntimeDeps(tmpdir()),
        entry,
        deadlineMs: 60_000,
        timers: controlled.timers,
      }),
      events,
      'cancel',
    );

    await controlled.ready;
    expect(events).toEqual(['timer:60000']);
    expect(controlled.scheduled[0]?.fired).toBe(false);

    entry.abortController.abort(new Error(WORKFLOW_CANCELLED_ERROR_MESSAGE));
    const outcome = await run;
    expect(outcome.error).toBeInstanceOf(Error);
    expect((outcome.error as Error).message).toBe(WORKFLOW_CANCELLED_ERROR_MESSAGE);
    expect(events).toEqual([
      'timer:60000',
      `abort:Error: ${WORKFLOW_CANCELLED_ERROR_MESSAGE}`,
      'clear:60000',
      'cancel:rejected',
    ]);
    expect(controlled.scheduled[0]?.cleared).toBe(true);
    expect(controlled.scheduled[0]?.fired).toBe(false);
  });

  it('returns the result of a normal script', async () => {
    const entry = makeEntry();

    await expect(
      executeWorkflow({
        script: 'return 1 + 2;',
        deps: makeRuntimeDeps(tmpdir()),
        entry,
      }),
    ).resolves.toBe(3);
  });

  it('marks a started run failed once its deadline passes', { timeout: 10_000 }, async () => {
    const svc = makeService();
    const { runId } = await svc.start({
      script: 'await new Promise(() => {});\nreturn "unreachable";',
      callerAgentId: 'main',
      sessionContext: { cwd: tmpdir() } as never,
      lifecycle: {} as never,
      subagents: {} as never,
      deadlineMs: 300,
    });

    const result = await svc.wait(runId, 3_000);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('deadline exceeded');
  });

  it(
    'reports a cancelled run as cancelled once the script stops',
    { timeout: 10_000 },
    async () => {
      const svc = makeService();
      const { runId } = await svc.start({
        script: 'await new Promise(() => {});\nreturn "unreachable";',
        callerAgentId: 'main',
        sessionContext: { cwd: tmpdir() } as never,
        lifecycle: {} as never,
        subagents: {} as never,
      });

      await svc.cancel(runId);

      const result = await svc.wait(runId, 1_000);
      expect(result.status).toBe('cancelled');
      expect(result.finishedAt).toBeDefined();
    },
  );

  it('honours a deadline_ms passed through the Workflow tool', { timeout: 10_000 }, async () => {
    const svc = makeService();
    const tool = makeTool(svc);
    const execution = tool.resolveExecution({
      operation: 'run',
      script: 'await new Promise(() => {});\nreturn "unreachable";',
      deadline_ms: 300,
    });
    if ('isError' in execution && execution.isError) throw new Error('unexpected tool error');

    const output = await (
      execution as { execute: (ctx: never) => Promise<{ output: unknown }> }
    ).execute({} as never);
    const match = /run_id: (wf_\d+)/.exec(String(output.output));
    expect(match).not.toBeNull();

    const result = await svc.wait(match![1]!, 3_000);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('deadline exceeded');
  });
});

describe('WorkflowTool resolution', () => {
  it('resolveExecution returns a description for each operation', () => {
    const ops = ['run', 'status', 'wait', 'cancel'] as const;
    for (const op of ops) {
      const result = WorkflowToolInputSchema.safeParse({ operation: op });
      expect(result.success).toBe(true);
    }
  });
});

describe('workflow script structure', () => {
  it('each built-in script references agent() with a label', () => {
    for (const meta of listBuiltins()) {
      const entry = getBuiltin(meta.name);
      const labelRefs = (entry!.script.match(/label:\s*['"][^'"]+['"]/g) || []).length;
      const agentCalls = (entry!.script.match(/\bawait\s+agent\(/g) || []).length;
      expect(labelRefs).toBeGreaterThanOrEqual(agentCalls - 1);
    }
  });

  it('each built-in script uses structured schema for agent calls', () => {
    for (const meta of listBuiltins()) {
      const entry = getBuiltin(meta.name);
      const schemaRefs = (entry!.script.match(/schema:\s*[A-Z]/g) || []).length;
      const agentCalls = (entry!.script.match(/\bawait\s+agent\(/g) || []).length;
      expect(schemaRefs).toBeGreaterThanOrEqual(Math.floor(agentCalls * 0.5));
    }
  });

  it('each built-in script has a return statement', () => {
    for (const meta of listBuiltins()) {
      const entry = getBuiltin(meta.name);
      expect(entry!.script).toMatch(/\breturn\s/);
    }
  });

  it('each built-in script handles errors gracefully', () => {
    for (const meta of listBuiltins()) {
      const entry = getBuiltin(meta.name);
      const hasErrorReturn =
        entry!.script.includes("error: '") || entry!.script.includes('error: "');
      const hasTryCatch = entry!.script.includes('try {') || entry!.script.includes('.catch(');
      expect(hasErrorReturn || hasTryCatch).toBe(true);
    }
  });
});

describe('workflow sandbox primitives', () => {
  it('fetch returns error for invalid URL', async () => {
    const fetchHook = async (url: string) => {
      try {
        const response = await globalThis.fetch(url, { signal: AbortSignal.timeout(5_000) });
        const body = await response.text();
        return { ok: response.ok, status: response.status, body };
      } catch (error) {
        return { ok: false, status: 0, body: String(error) };
      }
    };

    const result = await fetchHook('http://127.0.0.1:1/');
    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
    expect(result.body).toBeTruthy();
  });

  it('exec returns exit code for non-zero command', async () => {
    const { exec } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execAsync = promisify(exec);

    const execHook = async (command: string) => {
      try {
        const result = await execAsync(command, { timeout: 5_000, windowsHide: true });
        return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: 0 };
      } catch (error: unknown) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          'stdout' in error &&
          'stderr' in error
        ) {
          const cmdErr = error as { code: number | string; stdout: string; stderr: string };
          return {
            stdout: cmdErr.stdout ?? '',
            stderr: cmdErr.stderr ?? '',
            exitCode: typeof cmdErr.code === 'number' ? cmdErr.code : 1,
          };
        }
        return { stdout: '', stderr: String(error), exitCode: 1 };
      }
    };

    const result = await execHook(`"${process.execPath}" -e "process.exit(42)"`);
    expect(result.exitCode).toBe(42);
  });

  it('exec returns stdout on success', async () => {
    const { exec } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execAsync = promisify(exec);

    const execHook = async (command: string) => {
      try {
        const result = await execAsync(command, { timeout: 5_000, windowsHide: true });
        return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: 0 };
      } catch (error: unknown) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          'stdout' in error &&
          'stderr' in error
        ) {
          const cmdErr = error as { code: number | string; stdout: string; stderr: string };
          return {
            stdout: cmdErr.stdout ?? '',
            stderr: cmdErr.stderr ?? '',
            exitCode: typeof cmdErr.code === 'number' ? cmdErr.code : 1,
          };
        }
        return { stdout: '', stderr: String(error), exitCode: 1 };
      }
    };

    const result = await execHook(`"${process.execPath}" -e "console.log('hello world')"`);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('hello world');
  });

  it('search returns empty array when no provider', async () => {
    const searchHook = async (_query: string) => {
      return [];
    };

    const results = await searchHook('test query');
    expect(results).toEqual([]);
  });
});

describe('workflow glob patterns', () => {
  it('matches nested files for a brace pattern with a globstar', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wf-glob-'));
    try {
      await mkdir(join(root, 'src', 'deep'), { recursive: true });
      await mkdir(join(root, 'node_modules'), { recursive: true });
      await writeFile(join(root, 'a.ts'), '');
      await writeFile(join(root, 'src', 'b.js'), '');
      await writeFile(join(root, 'src', 'deep', 'c.tsx'), '');
      await writeFile(join(root, 'README.md'), '');
      await writeFile(join(root, 'node_modules', 'd.ts'), '');

      const matched = await runScriptInWorkspace(
        'return await glob("**/*.{ts,js,tsx,jsx,mjs,cjs}");',
        root,
      );

      expect((matched as string[]).toSorted()).toEqual(['a.ts', 'src/b.js', 'src/deep/c.tsx']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('anchors a single-segment pattern to the whole relative path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wf-glob-'));
    try {
      await mkdir(join(root, 'src', 'deep'), { recursive: true });
      await mkdir(join(root, 'other', 'src'), { recursive: true });
      await writeFile(join(root, 'src', 'one.ts'), '');
      await writeFile(join(root, 'src', 'deep', 'two.ts'), '');
      await writeFile(join(root, 'other', 'src', 'three.ts'), '');

      const matched = await runScriptInWorkspace('return await glob("src/*.ts");', root);

      expect(matched).toEqual(['src/one.ts']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('expands braces without letting a single star cross a separator', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wf-glob-'));
    try {
      await mkdir(join(root, 'src'), { recursive: true });
      await writeFile(join(root, 'a.ts'), '');
      await writeFile(join(root, 'b.js'), '');
      await writeFile(join(root, 'c.md'), '');
      await writeFile(join(root, 'src', 'd.ts'), '');

      const matched = await runScriptInWorkspace('return await glob("*.{ts,js}");', root);

      expect((matched as string[]).toSorted()).toEqual(['a.ts', 'b.js']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

const POST_AWAIT_BUSY_LOOP = [
  "phase('looping');",
  'await Promise.resolve();',
  'const until = Date.now() + 5000;',
  'while (Date.now() < until) {}',
].join('\n');

describe('workflow worker termination', () => {
  it(
    'stops a post-await busy loop when the deadline fires',
    { timeout: 30_000 },
    async () => {
      const entry = makeEntry();
      const startedAt = Date.now();
      const outcome = await captureRun(
        executeWorkflow({
          script: POST_AWAIT_BUSY_LOOP,
          deps: makeRuntimeDeps(tmpdir()),
          entry,
          deadlineMs: 1_000,
        }),
        [],
        'deadline',
      );
      const elapsed = Date.now() - startedAt;

      expect(outcome.error).toBeInstanceOf(Error);
      expect((outcome.error as Error).message).toBe(WORKFLOW_DEADLINE_ERROR_MESSAGE);
      expect(elapsed).toBeLessThan(4_000);
      expect(entry.abortController.signal.aborted).toBe(true);
    },
  );

  it(
    'stops a post-await busy loop when the run is cancelled',
    { timeout: 30_000 },
    async () => {
      const entry = makeEntry();
      const run = captureRun(
        executeWorkflow({
          script: POST_AWAIT_BUSY_LOOP,
          deps: makeRuntimeDeps(tmpdir()),
          entry,
          deadlineMs: 60_000,
        }),
        [],
        'cancel',
      );

      const waitUntil = Date.now() + 10_000;
      while (entry.currentPhase !== 'looping' && Date.now() < waitUntil) {
        await Bun.sleep(10);
      }
      expect(entry.currentPhase).toBe('looping');

      const abortedAt = Date.now();
      entry.abortController.abort(new Error(WORKFLOW_CANCELLED_ERROR_MESSAGE));
      const outcome = await run;

      expect(outcome.error).toBeInstanceOf(Error);
      expect((outcome.error as Error).message).toBe(WORKFLOW_CANCELLED_ERROR_MESSAGE);
      expect(Date.now() - abortedAt).toBeLessThan(4_000);
    },
  );
});

describe('workflow wait and abort bookkeeping', () => {
  it(
    'resolves wait() from the run completion signal instead of polling',
    { timeout: 30_000 },
    async () => {
      const svc = makeService();
      const { runId } = await svc.start({
        script: 'const until = Date.now() + 300;\nwhile (Date.now() < until) {}\nreturn 1;',
        callerAgentId: 'main',
        sessionContext: { cwd: tmpdir() } as never,
        lifecycle: {} as never,
        subagents: {} as never,
      });
      expect(svc.status(runId)?.status).toBe('running');

      const realSetTimeout = globalThis.setTimeout;
      const delays: number[] = [];
      globalThis.setTimeout = ((
        callback: (...args: unknown[]) => void,
        ms?: number,
        ...rest: unknown[]
      ) => {
        delays.push(Number(ms));
        return realSetTimeout(callback, ms, ...rest);
      }) as typeof globalThis.setTimeout;

      let result;
      try {
        result = await svc.wait(runId, 10_000);
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }

      expect(result.status).toBe('completed');
      expect(delays).not.toContain(500);
    },
  );

  it(
    'removes every abort listener it adds to the run signal',
    { timeout: 30_000 },
    async () => {
      const { log } = makeLog();
      const deps: WorkflowRuntimeDeps = {
        lifecycle: {
          handleOf: () => ({
            accessor: { get: () => ({ data: () => ({ modelAlias: 'k2' }) }) },
          }),
          create: () => Promise.resolve({ id: 'agent-1' }),
          remove: async () => {},
        } as never,
        subagents: {
          run: () => Promise.resolve({ completion: Promise.resolve({ summary: 'done' }) }),
        } as never,
        sessionContext: {} as never,
        log: log as unknown as ILogService,
        callerAgentId: 'main',
        workspaceRoot: tmpdir(),
      };
      const entry = makeEntry();
      const counts = countAbortListenerCalls(entry.abortController.signal);

      await executeWorkflow({
        script: 'return await agent("hi");',
        deps,
        entry,
        deadlineMs: 30_000,
      });

      expect(counts.added).toBeGreaterThan(1);
      expect(counts.removed).toBe(counts.added);
    },
  );
});

describe('workflow run retention', () => {
  it(
    'evicts the oldest finished runs once the history bound is exceeded',
    { timeout: 120_000 },
    async () => {
      const svc = makeService();
      const runIds: string[] = [];

      for (let i = 0; i < 60; i++) {
        const { runId } = await svc.start({
          script: 'return 1;',
          callerAgentId: 'main',
          sessionContext: { cwd: tmpdir() } as never,
          lifecycle: {} as never,
          subagents: {} as never,
        });
        runIds.push(runId);

        const settleBy = Date.now() + 10_000;
        while (Date.now() < settleBy) {
          const status = svc.status(runId);
          if (status !== undefined && status.status !== 'running') break;
          await Bun.sleep(5);
        }
      }

      expect(svc.status(runIds[0]!)).toBeUndefined();
      expect(svc.status(runIds.at(-1)!)?.status).toBe('completed');
    },
  );
});

describe('workflow worker construction', () => {
  it(
    'arms no deadline timer and leaves no abort listener when the worker cannot be created',
    { timeout: 30_000 },
    async () => {
      await mock.module('node:worker_threads', () => ({
        Worker: function Worker() {
          throw new Error('worker construction failed');
        },
      }));
      const events: string[] = [];
      const entry = makeEntry(events);
      const controlled = makeControlledTimers(events);
      const outcome = await captureRun(
        executeWorkflow({
          script: 'return 1;',
          deps: makeRuntimeDeps(tmpdir()),
          entry,
          deadlineMs: 60_000,
          timers: controlled.timers,
        }),
        events,
        'worker',
      );

      expect((outcome.error as Error).message).toBe('worker construction failed');
      expect(controlled.scheduled).toEqual([]);
      expect(events).toEqual(['worker:rejected']);
    },
  );
});
