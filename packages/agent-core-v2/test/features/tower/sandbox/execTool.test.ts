import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { promisify } from 'node:util';

import { say, type FakeModel } from '@moonshot-ai/testkit/model';
import { describe, expect, it, vi, type TestContext } from 'vitest';

import { IInstantiationService } from '#/_base/di/instantiation';
import { ServiceCollection } from '#/_base/di/serviceCollection';
import { toDisposable } from '#/_base/di/lifecycle';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { restoreTaskCompletions } from '#/features/task/agent/completionRestore';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { isTaskOutputFilePath } from '#/features/task/agent/persist';
import { TaskStarted, TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import type { AgentTaskInfo } from '#/features/task/agent/types';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { ToolCallStarted, ToolResultEvent } from '#/agent/toolExecutor/toolExecutorEvents';
import { IEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IFlagService } from '#/app/flag/flag';
import { TowerStore, TOWER_GIT_CONCURRENCY } from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_FLAG_ID, TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import { ITowerExecTool } from '#/features/tower/sandbox/exec';
import { TowerExecTool } from '#/features/tower/sandbox/execTool';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { ISessionSubagentService, type AgentRunHandle } from '#/features/subagent/session/subagent';
import { IWireService } from '#/wire/wire';
import { ToolExecutor, isToolDetachAck } from '@moonshot-ai/core/tool/tool-executor';
import type { AgentToolContext } from '#/agent/toolExecutor/toolExecutor';

import { stubFlag } from '../../../app/flag/stubs';
import { stubAgentContext } from '../../../agent/agentContext/stubs';
import {
  agentService,
  appService,
  testkitAgentFixtures,
  type TestAgentContext,
} from '../../../harness';
import { runNativeTool as executeTool, type NativeToolRunResult, type TestNativeToolContext } from '../../../tools/fixtures/execute-tool';

const execFileAsync = promisify(execFile);

const LEGACY_TOWER_TOOL_NAMES = [
  'TowerInit',
  'TowerPlan',
  'TowerSpawn',
  'TowerMerge',
  'TowerRebase',
  'TowerTeardown',
  'TowerComplete',
  'TowerSend',
  'TowerInbox',
  'TowerFinding',
  'TowerReview',
  'TowerMission',
  'TowerStatus',
] as const;

_setTowerFeatureAssembledForTests(true);

async function initGitRepo(repo: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: repo });
}

async function withTowerAgent(
  context: TestContext,
  body: (agent: TestAgentContext, repo: string, model: FakeModel) => Promise<void>,
  opts: {
    readonly permission?: 'auto' | 'manual';
    readonly approval?: IAgentToolApprovalService;
    readonly initialize?: boolean;
    readonly enter?: boolean;
  } = {},
): Promise<void> {
  const repo = await mkdtemp(join(tmpdir(), 'tower-exec-'));
  try {
    await initGitRepo(repo);
    await writeFile(join(repo, 'README.md'), '# fixture\n');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
    const fixtures = testkitAgentFixtures(
      appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
      ...(opts.approval === undefined
        ? []
        : [agentService(IAgentToolApprovalService, opts.approval)]),
      { cwd: repo },
    );
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await agent.restorePersisted();
        await agent.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });
        await agent.rpc.setPermission({ mode: opts.permission ?? 'auto' });
        if (opts.enter !== false) await agent.get(IAgentTowerService).enter();
        if (opts.initialize !== false) {
          await new TowerStore(repo).init(agent.get(ISessionContext).sessionId);
        }
        await body(agent, repo, model);
      });
    });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

function outputText(result: NativeToolRunResult): string {
  return typeof result.output === 'string'
    ? result.output
    : result.output.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function execContext(toolCallId = 'exec_1'): Pick<
  TestNativeToolContext<unknown>,
  'turnId' | 'toolCallId' | 'signal'
> {
  return { turnId: 2, toolCallId, signal: new AbortController().signal };
}

describe('TowerExecTool', () => {
  it('keeps TowerExec statically in the model baseline across tower exit/re-enter and disclosure changes, gating only execution', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const registry = agent.get(IAgentToolRegistryService);
      const select = agent.get(IAgentToolSelectService);
      const tower = agent.get(IAgentTowerService);

      expect(tower.isActive).toBe(false);
      expect(registry.resolve('TowerExec')?.deferred).toBeUndefined();
      for (const name of LEGACY_TOWER_TOOL_NAMES) {
        expect(registry.resolve(name), name).toBeUndefined();
      }
      for (const disclosure of [false, true]) {
        const tools = select.requestTools(select.defaultTools(disclosure), disclosure);
        expect(
          tools.some((tool) => tool.name === 'TowerExec' && tool.deferred !== true),
          `disclosure=${String(disclosure)}`,
        ).toBe(true);
        for (const name of LEGACY_TOWER_TOOL_NAMES) {
          expect(tools.map((tool) => tool.name), name).not.toContain(name);
        }
      }

      const inactiveCall = await executeTool(agent.get(ITowerExecTool), {
        args: { code: "console.log('x');" },
        ...execContext('exec_inactive'),
      });
      expect(inactiveCall.isError).toBe(true);
      expect(outputText(inactiveCall)).toContain('tower mode is not active');

      await tower.enter();
      await tower.exit();
      await tower.enter();

      expect(registry.resolve('TowerExec')).toBeDefined();
      for (const disclosure of [false, true]) {
        const tools = select.requestTools(select.defaultTools(disclosure), disclosure);
        expect(tools.some((tool) => tool.name === 'TowerExec' && tool.deferred !== true)).toBe(true);
      }
    }, { enter: false, initialize: false });
  });

  it('resets the main tower auto-wake counter on inbox ack and advancing actions, but not read-only calls', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const tower = agent.get(IAgentTowerService);
      const execTool = agent.get(ITowerExecTool);
      const driven = tower as unknown as { consecutiveAutoWakes: number };

      driven.consecutiveAutoWakes = 5;
      await executeTool(execTool, { args: { code: 'await tower.status(); await tower.missions(); console.log("read");' }, ...execContext('wake_read_only') });
      expect(tower.autoWakeState().consecutive).toBe(5);

      const ackRun = await executeTool(execTool, { args: { code: 'await tower.inbox.ack({ message_ids: ["seed-1"] }); console.log("acked");' }, ...execContext('wake_ack') });
      expect(ackRun.isError).toBeFalsy();
      expect(tower.autoWakeState().consecutive).toBe(0);

      driven.consecutiveAutoWakes = 4;
      await executeTool(execTool, { args: { code: 'const m = await tower.mission({ id: "missing" }).catch((e) => null); console.log(m === null);' }, ...execContext('wake_failed') });
      expect(tower.autoWakeState().consecutive).toBe(4);

      const planRun = await executeTool(execTool, { args: { code: 'const p = await tower.plan({ missions: [{ title: "Wake progress", scope: ["src/wake/**"] }] }); console.log(p.ok);' }, ...execContext('wake_plan') });
      expect(planRun.isError).toBeFalsy();
      expect(outputText(planRun)).toBe('true');
      expect(tower.autoWakeState().consecutive).toBe(0);
    });
  });

  it('validates read API arguments, documents typed contracts, and distills status, missions, gate, and inbox without hidden side effects', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const description = agent.get(ITowerExecTool).description;
      expect(description).toContain('findings: string');
      expect(description).toContain('checks?: string[]');
      expect(description).toContain('NOT an array');
      expect(description).toContain('severity?: "low" | "medium" | "high" | "critical"');
      expect(description).toContain('`suggested_fix` is required');
      expect(description).not.toContain('## Examples');

      const store = new TowerStore(repo);
      const before = JSON.stringify(await store.load());
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: `
            try {
              await tower.inbox.ack({ message_ids: [{ messageId: 'x' }] });
              console.log('accepted');
            } catch (e) {
              console.log(e.message);
            }
            try {
              await tower.inbox.list({ limit: 'many' });
              console.log('accepted');
            } catch (e) {
              console.log(e.message);
            }
            try {
              await tower.gate({ mission_id: 7 });
              console.log('accepted-gate');
            } catch (e) {
              console.log(e.message);
            }
            const init = await tower.init();
            if (!init.ok) throw new Error(init.output);
            const s = await tower.status();
            const m = await tower.missions();
            const g = await tower.gate();
            console.log('SUMMARY:' + JSON.stringify({
              initialized: s.initialized,
              base: m.base,
              missions: m.missions.length,
              openGates: g.length,
            }));
          `,
        },
        ...execContext('exec_read_api'),
      });
      expect(result.isError, outputText(result)).not.toBe(true);
      expect(outputText(result)).toContain('invalid arguments for tower.inbox.ack');
      expect(outputText(result)).toContain('invalid arguments for tower.inbox.list');
      expect(outputText(result)).toContain('invalid arguments for tower.gate');
      expect(outputText(result)).not.toContain('accepted');
      expect(JSON.stringify(await store.load())).toBe(before);
      const summaryLine = outputText(result)
        .split('\n')
        .find((line) => line.startsWith('SUMMARY:'));
      expect(summaryLine).toBe(
        'SUMMARY:' + JSON.stringify({ initialized: true, base: 'main', missions: 0, openGates: 0 }),
      );
      expect(summaryLine!.length).toBeLessThan(200);

      await store.send('w1', { to: 'tower', subject: 'review-request: M1', body: 'please review M1' });
      await store.send('w2', { to: 'tower', subject: 'heartbeat', body: 'still running' });
      const inboxResult = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: `
            const first = await tower.inbox.list({ limit: 10 });
            const second = await tower.inbox.list({ limit: 10 });
            const review = first.find(m => m.subject.startsWith('review-request'));
            await tower.inbox.ack({ message_ids: [review.messageId] });
            const remaining = await tower.inbox.list({ limit: 10 });
            console.log(JSON.stringify({
              first: first.length,
              second: second.length,
              acked: review.subject,
              remaining: remaining.map(m => m.subject),
            }));
          `,
        },
        ...execContext(),
      });
      expect(inboxResult.isError, outputText(inboxResult)).not.toBe(true);
      expect(JSON.parse(outputText(inboxResult))).toEqual({
        first: 2,
        second: 2,
        acked: 'review-request: M1',
        remaining: ['heartbeat'],
      });
    });
  });

  it('waits for delegated actions to settle when TowerExec is interrupted', async (context) => {
    await withTowerAgent(context, async (agent) => {
      let releaseHook!: () => void;
      let markEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      const hookGate = new Promise<void>((resolve) => {
        releaseHook = resolve;
      });
      const registration = agent.get(IAgentToolExecutorService).registerHook({
        starting: async (event) => {
          if (event.call.name !== 'TowerSend') return undefined;
          markEntered();
          await hookGate;
          return undefined;
        },
      });
      try {
        const controller = new AbortController();
        const pending = executeTool(agent.get(ITowerExecTool), {
          args: { code: "await tower.send({ to: 'all', subject: 's', body: 'b' });" },
          turnId: 2,
          toolCallId: 'exec_interrupt',
          signal: controller.signal,
        });
        await entered;
        controller.abort(new Error('user cancelled'));
        let settled = false;
        void pending.then(() => {
          settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        releaseHook();
        const result = await pending;
        expect(result.isError).toBe(true);
        expect(outputText(result)).toContain('aborted');
      } finally {
        registration.dispose();
      }
    });
  });

  it('delegates mutations to internal ops in a separate scheduler batch from the parent tool call, with observable calls and payload isolation', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const started: string[] = [];
      const finished: string[] = [];
      const bus = agent.get(IEventBus);
      const sub1 = bus.subscribe(ToolCallStarted, (e) => started.push(`${e.name}:${e.toolCallId}`));
      const sub2 = bus.subscribe(ToolResultEvent, (e) => finished.push(e.toolCallId));
      try {
        const result = await executeTool(agent.get(ITowerExecTool), {
          args: {
            code: `
              const r = await tower.finding({
                type: 'idea',
                title: 'bulk finding',
                summary: 's',
                details: 'BULK_PAYLOAD_'.repeat(200),
                suggested_fix: 'f',
              });
              console.log(JSON.stringify({ ok: r.ok }));
            `,
          },
          ...execContext('exec_1'),
        });
        expect(result.isError, outputText(result)).not.toBe(true);
        expect(result.output).toBe('{"ok":true}');
        expect(outputText(result)).not.toContain('BULK_PAYLOAD_');
        expect(started).toContain('TowerFinding:exec_1:1');
        expect(finished).toContain('exec_1:1');

        const findingsDir = join(repo, '.tower/comms/findings');
        const files = await readdir(findingsDir);
        expect(files.length).toBeGreaterThan(0);

        const contextText = agent.allEvents
          .filter((entry) => entry.type === '[wire]' && entry.event === 'context.append_message')
          .map((entry) => JSON.stringify(entry.args))
          .join('\n');
        expect(contextText).not.toContain('BULK_PAYLOAD_');

        const spy = vi.spyOn(agent.get(IAgentToolExecutorService).executor, 'execute');
        const ctxWithStep = Object.assign(execContext('exec_step'), { step: 7 });
        const batched = await executeTool(agent.get(ITowerExecTool), {
          args: {
            code: `
              const input = { type: 'idea', title: 't', summary: 's', details: 'd', suggested_fix: 'f' };
              const results = await Promise.all([tower.finding(input), tower.finding({ ...input, title: 't2' })]);
              console.log(JSON.stringify(results.map(r => r.ok)));
            `,
          },
          ...ctxWithStep,
        });
        expect(batched.isError, outputText(batched)).not.toBe(true);
        expect(JSON.parse(outputText(batched))).toEqual([true, true]);
        const innerContexts = spy.mock.calls.map(([, callContext]) => callContext);
        expect(innerContexts).toHaveLength(2);
        expect(innerContexts.every((callContext) => callContext.step === -8)).toBe(true);
      } finally {
        sub1.dispose();
        sub2.dispose();
      }
    });
  });

  it('runs sandbox actions through the real tool executor without deadlocking on the parent batch lease', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const toolExecutor = agent.get(IAgentToolExecutorService);
      const executor = toolExecutor.executor;
      const controller = new AbortController();
      const handler = executor.execute(
        {
          type: 'function',
          id: 'loop-tower-exec-1',
          name: 'TowerExec',
          arguments: JSON.stringify({
            code: `
              const init = await tower.init({});
              const plan = await tower.plan({ missions: [
                { title: 'Core module', scope: ['src/core/**'] },
                { title: 'UI module', scope: ['src/ui/**'] },
              ] });
              const findings = await Promise.all([
                tower.finding({ type: 'idea', title: 'f1', summary: 's', details: 'd', suggested_fix: 'f' }),
                tower.finding({ type: 'improve', title: 'f2', summary: 's', details: 'd', suggested_fix: 'f' }),
              ]);
              const sent = await tower.send({ to: 'all', subject: 'notice', body: 'hello' });
              const status = await tower.status();
              const gates = await tower.gate();
              console.log(JSON.stringify({
                init: init.ok,
                plan: plan.ok,
                findings: findings.map((f) => f.ok),
                sent: sent.ok,
                open: status.missions.length,
                gates: gates.length,
              }));
            `,
          }),
        },
        { origin: 'loop', turnId: 9, step: 2 },
      );
      controller.signal.addEventListener('abort', () => { void handler.stop(controller.signal.reason); }, { once: true });
      const watchdog = setTimeout(() => controller.abort('test watchdog: tool executor deadlocked'), 5_000);
      let response;
      try {
        response = await handler.wait();
      } finally {
        clearTimeout(watchdog);
        toolExecutor.release(handler.taskId);
      }
      expect(controller.signal.aborted).toBe(false);
      expect(response.outcome.type).toBe('success');
      const text = response.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      expect(JSON.parse(text)).toEqual({
        init: true,
        plan: true,
        findings: [true, true],
        sent: true,
        open: 2,
        gates: 2,
      });
      const commFiles = await readdir(join(repo, '.tower/comms'));
      expect(commFiles).not.toContain('state.json.lock');
      expect(commFiles).not.toContain('inbox.lock');
    }, { initialize: false });
  });

  it('fails fast on a leased branch and leaves no protocol locks behind after abort', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const tower = agent.get(IAgentTowerService);
      const toolExecutor = agent.get(IAgentToolExecutorService);
      const executor = toolExecutor.executor;
      const store = new TowerStore(repo);
      await store.plan([{ title: 'Core module', scope: ['src/core/**'] }]);
      await execFileAsync('git', ['branch', 'feat/core-module'], { cwd: repo });

      let releaseLease!: () => void;
      const leaseHeld = new Promise<void>((resolve) => { releaseLease = resolve; });
      let markLeased!: () => void;
      const leased = new Promise<void>((resolve) => { markLeased = resolve; });
      const leaseOwner = tower.withBranchLease('feat/core-module', async () => {
        markLeased();
        await leaseHeld;
      });
      try {
        await leased;
        const blocked = executor.execute(
          {
            type: 'function',
            id: 'loop-tower-exec-leased',
            name: 'TowerExec',
            arguments: JSON.stringify({
              code: `
                const r = await tower.merge({ branch: 'feat/core-module' });
                console.log(JSON.stringify({ ok: r.ok, output: r.output }));
              `,
            }),
          },
          { origin: 'loop', turnId: 10, step: 0 },
        );
        try {
          const blockedResponse = await blocked.wait();
          const text = blockedResponse.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
          const parsed = JSON.parse(text) as { ok: boolean; output: string };
          expect(parsed.ok).toBe(false);
          expect(parsed.output).toContain('leased by another tower merge/rebase');
        } finally {
          toolExecutor.release(blocked.taskId);
        }
      } finally {
        releaseLease();
        await leaseOwner;
      }

      const controller = new AbortController();
      const running = executor.execute(
        {
          type: 'function',
          id: 'loop-tower-exec-abort',
          name: 'TowerExec',
          arguments: JSON.stringify({
            code: `
              await tower.send({ to: 'all', subject: 'before abort', body: 'x' });
              await sleep(5000);
            `,
          }),
        },
        { origin: 'loop', turnId: 11, step: 0 },
      );
      controller.signal.addEventListener('abort', () => { void running.stop(controller.signal.reason); }, { once: true });
      setTimeout(() => controller.abort('user cancel'), 100).unref();
      const abortedResponse = await running.wait();
      toolExecutor.release(running.taskId);
      expect(abortedResponse.outcome.type).not.toBe('success');
      const commFiles = await readdir(join(repo, '.tower/comms'));
      expect(commFiles).not.toContain('state.json.lock');
      expect(commFiles).not.toContain('inbox.lock');
    });
  });

  it('still routes internal mutations through the permission gate in manual mode', async (context) => {
    const requestToolApproval = vi.fn(async () => ({
      kind: 'deny' as const,
      result: { output: 'denied in test', isError: true as const },
    }));
    const approval = {
      _serviceBrand: undefined,
      requestToolApproval,
      resolvePermissionResolution: async () => undefined,
      formatDenyMessage: (message: string) => message,
      formatApprovalRejectionMessage: (_name: unknown, result: { decision: string }) => `denied: ${result.decision}`,
    } as unknown as IAgentToolApprovalService;

    await withTowerAgent(context, async (agent, repo) => {
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: `
            const r = await tower.send({ to: 'all', subject: 's', body: 'b' });
            console.log(JSON.stringify({ ok: r.ok, output: r.output }));
          `,
        },
        ...execContext(),
      });
      expect(result.isError, outputText(result)).not.toBe(true);
      expect(result.output).toContain('"ok":false');
      expect(result.output).toContain('denied in test');
      expect(requestToolApproval).toHaveBeenCalledOnce();
      const store = new TowerStore(repo);
      expect(await store.readUnreadInbox('all', 10)).toEqual([]);
    }, { permission: 'manual', approval });
  });

  it('scopes handover field notes to worker writes and lets main and workers read them across worktrees', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const store = new TowerStore(repo);
      await store.startHandover({
        vision: 'notes test',
        boundaries: '',
        directions: [],
        startedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
        permissionModeBefore: 'auto',
      });
      const [mission] = await store.plan([{ title: 'M1 notes mission', scope: ['src/**'], kind: 'survey' }]);
      const parentExecutor = agent.get(IAgentToolExecutorService);
      const inner = new ToolExecutor<AgentToolContext>([]);
      const workerExecutor: IAgentToolExecutorService = {
        _serviceBrand: undefined,
        executor: inner,
        registerHook: () => toDisposable(() => {}),
        registerArgumentRewriter: () => toDisposable(() => {}),
        registerPermitting: () => toDisposable(() => {}),
        registerResultSettler: () => toDisposable(() => {}),
        registerRetiredTool: () => toDisposable(() => {}),
        handlers: () => parentExecutor.handlers(),
        handler: (taskId) => parentExecutor.handler(taskId),
        handlerForCall: (callId) => parentExecutor.handlerForCall(callId),
        release: (taskId) => parentExecutor.release(taskId),
        recordDupType: () => {},
      };
      const workerIx = agent.get(IInstantiationService).createChild(
        new ServiceCollection(
          [IAgentScopeContext, { _serviceBrand: undefined, agentId: 'agent-w1', scope: (subKey?: string) => subKey ?? '' }],
          [IAgentLoopService, { data: () => ({ profileName: TOWER_WORKER_PROFILE }) }],
          [IAgentToolExecutorService, workerExecutor],
        ),
      );
      await store.registerSpawnedAgent(
        {
          name: 'w1',
          agentId: 'agent-w1',
          sessionId: agent.get(ISessionContext).sessionId,
          kind: 'worker',
          missionId: mission!.id,
          branch: mission!.branch,
          worktree: mission!.worktree,
          spawnedAt: new Date().toISOString(),
        },
        { id: mission!.id, owner: 'w1' },
      );

      const workerExec = workerIx.createInstance(TowerExecTool);
      const workerResult = await executeTool(workerExec, {
        args: {
          code: `
            const w = await tower.handover.note({ kind: 'dead-end', text: '基线缺少 LOCAL_TEST_FLAG 直接跑 pnpm test 必挂，退出码 1' });
            await tower.handover.note({ kind: 'dead-end', text: '基线缺少 LOCAL_TEST_FLAG 直接跑 pnpm test 必挂，退出码 1' });
            const read = await tower.handover.notes();
            return { ok: w.ok, hasNote: read.notes.includes('LOCAL_TEST_FLAG') };
          `,
        },
        ...execContext('worker_note_write'),
      });
      expect(workerResult.isError).toBeFalsy();
      expect(outputText(workerResult)).toContain('"hasNote": true');
      const notesFile = await readFile(join(repo, '.tower', 'HANDOVER-NOTES.md'), 'utf8');
      expect(notesFile.split('**[dead-end]**').length - 1).toBe(1);
      expect(notesFile).toContain('w1');

      const mainExec = agent.get(IInstantiationService).createInstance(TowerExecTool);
      const mainResult = await executeTool(mainExec, {
        args: {
          code: `
            const read = await tower.handover.notes();
            return { saw: read.notes.includes('LOCAL_TEST_FLAG'), noteType: typeof tower.handover.note };
          `,
        },
        ...execContext('main_note_read'),
      });
      expect(mainResult.isError).toBeFalsy();
      const mainOut = outputText(mainResult);
      expect(mainOut).toContain('"saw": true');
      expect(mainOut).toContain('"noteType": "undefined"');
      expect((await readFile(join(repo, '.tower', 'HANDOVER-NOTES.md'), 'utf8')).includes('主控尝试伪造')).toBe(false);

      await store.stopHandover('done', { byUser: true });
      const afterStop = await executeTool(workerExec, {
        args: {
          code: `
            try {
              await tower.handover.note({ kind: 'evidence', text: 'handover 已退出后 worker 不应再写本轮交接笔记' });
              return 'unexpected-ok';
            } catch (e) {
              return String(e?.message ?? e);
            }
          `,
        },
        ...execContext('worker_note_after_stop'),
      });
      expect(outputText(afterStop)).toContain('handover is not active');
    });
  });

  it('lets a tower worker complete its mission through TowerExec while hiding main-only ops', async (context) => {
    await withTowerAgent(context, async (agent, repo, model) => {
      const store = new TowerStore(repo);
      const [mission] = await store.plan([{ title: 'M1 worker flow', scope: ['src/**'], kind: 'survey' }]);
      await store.addWorktree(mission!.worktree, mission!.branch, 'main');
      const parentExecutor = agent.get(IAgentToolExecutorService);
      const inner = new ToolExecutor<AgentToolContext>([]);
      const workerExecutor: IAgentToolExecutorService = {
        _serviceBrand: undefined,
        executor: inner,
        registerHook: () => toDisposable(() => {}),
        registerArgumentRewriter: () => toDisposable(() => {}),
        registerPermitting: () => toDisposable(() => {}),
        registerResultSettler: () => toDisposable(() => {}),
        registerRetiredTool: () => toDisposable(() => {}),
        handlers: () => parentExecutor.handlers(),
        handler: (taskId) => parentExecutor.handler(taskId),
        handlerForCall: (callId) => parentExecutor.handlerForCall(callId),
        release: (taskId) => parentExecutor.release(taskId),
        recordDupType: () => {},
      };
      const workerIx = agent.get(IInstantiationService).createChild(new ServiceCollection(
        [IAgentScopeContext, {
          _serviceBrand: undefined,
          agentId: 'agent-w1',
          scope: (subKey?: string) => subKey ?? '',
        }],
        [IAgentLoopService, {
          data: () => ({ profileName: TOWER_WORKER_PROFILE }),
        }],
        [IAgentToolExecutorService, workerExecutor],
      ));
      await store.registerSpawnedAgent(
        {
          name: 'w1',
          agentId: 'agent-w1',
          sessionId: agent.get(ISessionContext).sessionId,
          kind: 'worker',
          missionId: mission!.id,
          branch: mission!.branch,
          worktree: mission!.worktree,
          spawnedAt: new Date().toISOString(),
        },
        { id: mission!.id, owner: 'w1' },
      );

      const workerExec = workerIx.createInstance(TowerExecTool);
      expect(workerExec.description).toContain('tower.complete');
      expect(workerExec.description).toContain('findings: string');
      expect(workerExec.description).not.toContain('## Example');
      expect(workerExec.description).not.toContain('tower.spawn({ name');

      const forbidden = await executeTool(workerExec, {
        args: {
          code: `
            const results = [];
            try { await tower.spawn({}); results.push('spawn:allowed'); } catch { results.push('spawn:denied'); }
            try { await tower.merge({}); results.push('merge:allowed'); } catch { results.push('merge:denied'); }
            try { await tower.gate(); results.push('gate:allowed'); } catch { results.push('gate:denied'); }
            console.log(JSON.stringify(results));
          `,
        },
        ...execContext('worker_forbidden'),
      });
      expect(forbidden.isError, outputText(forbidden)).not.toBe(true);
      expect(JSON.parse(outputText(forbidden))).toEqual([
        'spawn:denied',
        'merge:denied',
        'gate:denied',
      ]);

      model.lane('main').script(say('Noted the M1 completion.'));
      const wakeTurnEnded = new Promise<void>((resolve) => {
        const subscription = agent.get(IEventBus).subscribe(CoreLoopEvent, (envelope) => {
          if (envelope.event.type !== 'turn.ended') return;
          subscription.dispose();
          resolve();
        });
      });
      const result = await executeTool(workerExec, {
        args: {
          code: `
            const s = await tower.status();
            const note = await tower.mission({ id: '${mission!.id}', note: 'progress' });
            const done = await tower.complete({ report: 'implemented and tested' });
            console.log(JSON.stringify({ active: s.active, note: note.ok, done: done.ok }));
          `,
        },
        ...execContext('worker_ok'),
      });
      expect(result.isError, outputText(result)).not.toBe(true);
      expect(JSON.parse(outputText(result))).toEqual({ active: true, note: true, done: true });
      const state = await store.load();
      expect(state.missions.find((m) => m.id === mission!.id)?.status).toBe('completed');
      await wakeTurnEnded;
      expect(model.requests('main')).toHaveLength(1);
      expect(model.requests('main')[0]!.userTextsSinceReply.join('\n')).toContain(`- ${mission!.id}: gate=READY reasons=none`);
    });
  });

  it('bounds gate evaluation concurrency across pending missions', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const store = new TowerStore(repo);
      await store.plan(
        Array.from({ length: TOWER_GIT_CONCURRENCY + 4 }, (_, index) => ({
          title: `M${String(index + 1)} gate probe ${String(index)}`,
          scope: [`src/m${String(index)}/**`],
        })),
      );
      let active = 0;
      let maximum = 0;
      const gate = vi.spyOn(TowerStore.prototype, 'missionGate').mockImplementation(async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        await Promise.resolve();
        await Promise.resolve();
        active -= 1;
        return {
          ready: false,
          noop: false,
          blocks: [{ reason: 'not-completed', message: 'blocked' }],
          observations: { baseTip: 'a', headTip: 'a', baseDirtyFiles: [] },
        };
      });
      try {
        const result = await executeTool(agent.get(ITowerExecTool), {
          args: {
            code: `
              const gates = await tower.gate();
              console.log(JSON.stringify(gates.length));
            `,
          },
          ...execContext('exec_gate'),
        });
        expect(result.isError, outputText(result)).not.toBe(true);
        expect(outputText(result)).toBe(String(TOWER_GIT_CONCURRENCY + 4));
        expect(maximum).toBe(TOWER_GIT_CONCURRENCY);
      } finally {
        gate.mockRestore();
      }
    });
  });

  it('releases delegated spawn handlers once the background worker completes', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const store = new TowerStore(repo);
      const [mission] = await store.plan([{ title: 'M1 release flow', scope: ['src/**'] }]);
      let resolveWorker!: (value: { summary: string }) => void;
      const completion = new Promise<{ summary: string }>((resolve) => {
        resolveWorker = resolve;
      });
      void completion.catch(() => {});

      const createdAgentId = 'agent-spawned';
      const createdHandle = {
        id: createdAgentId,
        accessor: {
          get: (id: unknown) => {
            if (id === IAgentPermissionModeService) return { setMode: () => {} };
            if (id === IAgentLoopService) {
              return {
                data: () => ({ activeToolNames: undefined, disallowedTools: [] }),
                update: () => {},
                settledTools: () => undefined,
                getEffectiveThinkingLevel: () => 'off',
                republishStatus: () => {},
              };
            }
            if (id === IAgentScopeContext) {
              return { agentId: createdAgentId, agentContext: stubAgentContext(createdAgentId, 1) };
            }
            return undefined;
          },
        },
      } as never;
      const lifecycleStub = {
        list: () => [],
        handleOf: (agentId: string) =>
          agentId === 'main' ? mainHandle : agentId === createdAgentId ? createdHandle : undefined,
        create: async () => stubAgentContext(createdAgentId, 1),
      };
      const mainHandle = {
        id: 'main',
        accessor: {
          get: (id: unknown) => {
            if (id === IEventBus) return agent.get(IEventBus);
            if (id === IEventDispatcher) return agent.get(IEventDispatcher);
            if (id === IAgentLifecycleService) return lifecycleStub;
            return undefined;
          },
        },
      } as never;
      const execIx = agent.get(IInstantiationService).createChild(new ServiceCollection(
        [IAgentLifecycleService, lifecycleStub],
        [ISessionSubagentService, {
          run: async (created: { agentId: string }) =>
            ({ agentId: created.agentId, turn: undefined, completion }) as unknown as AgentRunHandle,
        }],
      ));
      const execTool = execIx.createInstance(TowerExecTool);
      const executor = agent.get(IAgentToolExecutorService);
      const hasLiveWorkerHandler = (): boolean =>
        executor.handlers().some((h) => {
          const task = h.snapshot().fields.task;
          return task?.kind === 'agent' && task.agentId === createdAgentId;
        });

      const spawned = await executeTool(execTool, {
        args: {
          code: `
            const r = await tower.spawn({ name: 'w1', kind: 'worker', mission_id: '${mission!.id}' });
            console.log(JSON.stringify({ detached: r.detached, agent: r.fields.task?.agentId }));
          `,
        },
        ...execContext('exec_spawn'),
      });
      expect(spawned.isError, outputText(spawned)).not.toBe(true);
      expect(JSON.parse(outputText(spawned))).toEqual({ detached: true, agent: createdAgentId });
      expect(hasLiveWorkerHandler()).toBe(true);

      const busyGate = await executeTool(execTool, {
        args: {
          code: `
            const g = await tower.gate({ mission_id: 'M1' });
            console.log(JSON.stringify(g.blocks.map(b => b.reason)));
          `,
        },
        ...execContext('exec_gate_busy'),
      });
      expect(JSON.parse(outputText(busyGate))).toContain('worker-busy');

      resolveWorker({ summary: 'done' });
      await vi.waitFor(() => {
        expect(hasLiveWorkerHandler()).toBe(false);
      });

      const settledGate = await executeTool(execTool, {
        args: {
          code: `
            const g = await tower.gate({ mission_id: 'M1' });
            console.log(JSON.stringify(g.blocks.map(b => b.reason)));
          `,
        },
        ...execContext('exec_gate_idle'),
      });
      expect(JSON.parse(outputText(settledGate))).not.toContain('worker-busy');
    });
  });

  it('tracks detached tower workers as session background tasks until they settle', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const store = new TowerStore(repo);
      const [mission] = await store.plan([{ title: 'M1 task tracking', scope: ['src/**'] }]);
      let resolveWorker!: (value: { summary: string }) => void;
      const completion = new Promise<{ summary: string }>((resolve) => {
        resolveWorker = resolve;
      });
      void completion.catch(() => {});

      const createdAgentId = 'agent-tracked';
      const createdHandle = {
        id: createdAgentId,
        accessor: {
          get: (id: unknown) => {
            if (id === IAgentPermissionModeService) return { setMode: () => {} };
            if (id === IAgentLoopService) {
              return {
                data: () => ({ activeToolNames: undefined, disallowedTools: [] }),
                update: () => {},
                settledTools: () => undefined,
                getEffectiveThinkingLevel: () => 'off',
                republishStatus: () => {},
              };
            }
            if (id === IAgentScopeContext) {
              return { agentId: createdAgentId, agentContext: stubAgentContext(createdAgentId, 1) };
            }
            return undefined;
          },
        },
      } as never;
      const lifecycleStub = {
        list: () => [],
        handleOf: (agentId: string) =>
          agentId === 'main' ? mainHandle : agentId === createdAgentId ? createdHandle : undefined,
        create: async () => stubAgentContext(createdAgentId, 1),
      };
      const mainHandle = {
        id: 'main',
        accessor: {
          get: (id: unknown) => {
            if (id === IEventBus) return agent.get(IEventBus);
            if (id === IEventDispatcher) return agent.get(IEventDispatcher);
            if (id === IAgentLifecycleService) return lifecycleStub;
            return undefined;
          },
        },
      } as never;
      const execIx = agent.get(IInstantiationService).createChild(new ServiceCollection(
        [IAgentLifecycleService, lifecycleStub],
        [ISessionSubagentService, {
          run: async (created: { agentId: string }) =>
            ({ agentId: created.agentId, turn: undefined, completion }) as unknown as AgentRunHandle,
        }],
      ));
      const started: AgentTaskInfo[] = [];
      const terminated: AgentTaskInfo[] = [];
      const bus = agent.get(IEventBus);
      const subscriptions = [
        bus.subscribe(TaskStarted, (event) => started.push(event.info)),
        bus.subscribe(TaskTerminatedNotice, (event) => terminated.push(event.info)),
      ];
      try {
        const activity = agent.get(ISessionActivityView);
        expect(activity.state().busy).toBe(false);
        const execTool = execIx.createInstance(TowerExecTool);
        const spawned = await executeTool(execTool, {
          args: {
            code: `await tower.spawn({ name: 'w-tracked', kind: 'worker', mission_id: '${mission!.id}' });`,
          },
          ...execContext('exec_track_spawn'),
        });
        expect(spawned.isError, outputText(spawned)).not.toBe(true);
        await vi.waitFor(() => {
          expect(started).toHaveLength(1);
          expect(activity.state().busy).toBe(true);
        });
        expect(started[0]).toMatchObject({
          kind: 'agent',
          agentId: createdAgentId,
          status: 'running',
          detached: true,
          terminalNotificationSuppressed: true,
        });
        expect(terminated).toHaveLength(0);

        const wire = agent.get(IWireService);
        const taskOutputs = agent.get(IAgentTaskOutputService);
        await agent.get(IEventDispatcher).flush();
        await wire.flush();
        expect(await restoreTaskCompletions({
          wire,
          agentId: 'main',
          taskOutputs,
          messages: [],
          isLive: () => false,
        })).toEqual([]);

        resolveWorker({ summary: 'done' });
        await vi.waitFor(() => {
          expect(terminated).toHaveLength(1);
          expect(activity.state().busy).toBe(false);
        });
        expect(terminated[0]).toMatchObject({
          taskId: started[0]!.taskId,
          kind: 'agent',
          agentId: createdAgentId,
          status: 'completed',
          terminalNotificationSuppressed: true,
        });
        await agent.get(IEventDispatcher).flush();
        await wire.flush();
        expect(await restoreTaskCompletions({
          wire,
          agentId: 'main',
          taskOutputs,
          messages: [],
          isLive: () => false,
        })).toEqual([]);
      } finally {
        for (const subscription of subscriptions) subscription.dispose();
      }
    });
  });

  it('spawns multiple workers via Promise.all in real executor batches without holding the batch lease past detach', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const store = new TowerStore(repo);
      await store.plan([
        { title: 'Alpha module', scope: ['src/alpha/**'] },
        { title: 'Beta module', scope: ['src/beta/**'] },
      ]);
      const handles = new Map<string, unknown>();
      let createdSeq = 0;
      const runResolvers = new Map<string, (value: { summary: string }) => void>();
      const runPromises = new Map<string, Promise<{ summary: string }>>();
      const mainHandle = {
        id: 'main',
        accessor: {
          get: (token: unknown) => {
            if (token === IEventBus) return agent.get(IEventBus);
            if (token === IEventDispatcher) return agent.get(IEventDispatcher);
            if (token === IAgentLifecycleService) return lifecycleAdapter;
            return undefined;
          },
        },
      } as never;
      const lifecycleAdapter = {
        list: () => [],
        handleOf: (agentId: string) => (agentId === 'main' ? mainHandle : handles.get(agentId)),
        create: async () => {
          createdSeq += 1;
          const agentId = `agent-fleet-${String(createdSeq)}`;
          const promise = new Promise<{ summary: string }>((resolve) => {
            runResolvers.set(agentId, resolve);
          });
          void promise.catch(() => {});
          runPromises.set(agentId, promise);
          handles.set(agentId, {
            id: agentId,
            accessor: {
              get: (token: unknown) => {
                if (token === IAgentPermissionModeService) return { setMode: () => {} };
                if (token === IAgentLoopService) {
                  return {
                    data: () => ({ activeToolNames: undefined, disallowedTools: [] }),
                    update: () => {},
                    settledTools: () => undefined,
                    getEffectiveThinkingLevel: () => 'off',
                    republishStatus: () => {},
                  };
                }
                if (token === IAgentScopeContext) {
                  return { agentId, agentContext: stubAgentContext(agentId, 1) };
                }
                return undefined;
              },
            },
          });
          return stubAgentContext(agentId, 1);
        },
      };
      const execIx = agent.get(IInstantiationService).createChild(new ServiceCollection(
        [IAgentLifecycleService, lifecycleAdapter],
        [ISessionSubagentService, {
          run: async (created: { agentId: string }) =>
            ({
              agentId: created.agentId,
              turn: undefined,
              completion: runPromises.get(created.agentId)!,
            }) as unknown as AgentRunHandle,
        }],
      ));
      void execIx.createInstance(TowerExecTool);
      const toolExecutor = agent.get(IAgentToolExecutorService);
      const controller = new AbortController();
      const handler = toolExecutor.executor.execute(
        {
          type: 'function',
          id: 'loop-fleet-spawn',
          name: 'TowerExec',
          arguments: JSON.stringify({
            code: `
              const rs = await Promise.all([
                tower.spawn({ name: 'w-alpha', kind: 'worker', mission_id: 'M1' }),
                tower.spawn({ name: 'w-alpha-2', kind: 'worker', mission_id: 'M1' }),
                tower.spawn({ name: 'w-beta', kind: 'worker', mission_id: 'M2' }),
              ]);
              const gates = await tower.gate();
              const state = await tower.missions({ include_closed: true });
              console.log(JSON.stringify({
                spawns: rs.map((r) => ({ ok: r.ok, detached: r.detached, agent: r.fields.task?.agentId, output: r.output })),
                owners: Object.fromEntries(state.missions.map((m) => [m.id, m.owner])),
                gates: gates.map((g) => ({ id: g.missionId, busy: g.blocks.some((b) => b.reason === 'worker-busy') })),
              }));
            `,
          }),
        },
        { origin: 'loop', turnId: 12, step: 0 },
      );
      controller.signal.addEventListener('abort', () => { void handler.stop(controller.signal.reason); }, { once: true });
      const watchdog = setTimeout(() => controller.abort('fleet spawn deadlocked'), 5_000);
      try {
        const response = await handler.wait();
        expect(controller.signal.aborted).toBe(false);
        expect(response.outcome.type).toBe('success');
        const text = response.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
        const parsed = JSON.parse(text) as {
          spawns: Array<{ ok: boolean; detached?: boolean; agent?: string; output: string }>;
          owners: Record<string, string | undefined>;
          gates: Array<{ id: string; busy: boolean }>;
        };
        expect(parsed.spawns[0], text).toMatchObject({ ok: true, detached: true, agent: 'agent-fleet-1' });
        expect(parsed.spawns[1]?.ok, text).toBe(false);
        expect(parsed.spawns[1]?.output, text).toContain('already has live worker "w-alpha"');
        expect(parsed.spawns[2], text).toMatchObject({ ok: true, detached: true, agent: 'agent-fleet-2' });
        expect(parsed.owners).toEqual({ M1: 'w-alpha', M2: 'w-beta' });
        expect(parsed.gates).toEqual([
          { id: 'M1', busy: true },
          { id: 'M2', busy: true },
        ]);
      } finally {
        clearTimeout(watchdog);
        for (const resolve of runResolvers.values()) resolve({ summary: 'done' });
        await vi.waitFor(() => {
          expect(
            toolExecutor.handlers().some((h) => h.snapshot().fields.task?.kind === 'agent'),
          ).toBe(false);
        });
        toolExecutor.release(handler.taskId);
      }
    });
  });

  it('enforces TowerExec execution gates and the script operation budget', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const runaway = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: 'for (let i = 0; i < 100; i++) await tower.missions();',
        },
        ...execContext(),
      });
      expect(runaway.isError).toBe(true);
      expect(outputText(runaway)).toContain('operation budget');

      const backgroundWait = await executeTool(agent.get(ITowerExecTool), {
        args: { code: 'await sleep(30_000);' },
        ...execContext(),
      });
      expect(backgroundWait.isError).toBe(true);
      expect(outputText(backgroundWait)).toContain('cannot wait on background agents');

      const scope = agent.get(IAgentScopeContext);
      const scopeSpy = vi.spyOn(scope, 'agentId', 'get').mockReturnValue('agent-worker');
      const nonMain = await executeTool(agent.get(ITowerExecTool), {
        args: { code: "console.log('x');" },
        ...execContext(),
      });
      scopeSpy.mockRestore();
      expect(nonMain.isError).toBe(true);
      expect(outputText(nonMain)).toContain('only available to the tower main agent and tower workers');

      await agent.get(IAgentTowerService).exit();
      const inactive = await executeTool(agent.get(ITowerExecTool), {
        args: { code: "console.log('x');" },
        ...execContext(),
      });
      expect(inactive.isError).toBe(true);
      expect(outputText(inactive)).toContain('tower mode is not active');
    });
  });

  it('blocks direct model calls to removed tower tools, honors session deny rules, and still allows TowerExec internal dispatch', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const execTool = agent.get(ITowerExecTool);
      const executor = agent.get(IAgentToolExecutorService);

      const direct = executor.executor.execute(
        {
          type: 'function',
          id: 'direct-spawn',
          name: 'TowerSpawn',
          arguments: JSON.stringify({ name: 'w-direct', kind: 'worker', mission_id: 'M1' }),
        },
        { origin: 'loop', turnId: 3 },
      );
      const directResponse = await direct.wait();
      expect(isToolDetachAck(directResponse)).toBe(false);
      if (isToolDetachAck(directResponse)) throw new Error('unexpected detach ack');
      expect(directResponse.outcome.type).not.toBe('success');
      const directText = directResponse.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('');
      expect(directText).toContain('TowerSpawn is no longer a tool');
      expect(directText).toContain('TowerExec');

      const viaSandbox = await executeTool(execTool, {
        args: {
          code: `
            const r = await tower.finding({ type: 'idea', title: 't', summary: 's', details: 'd', suggested_fix: 'f' });
            console.log(JSON.stringify({ ok: r.ok }));
          `,
        },
        ...execContext('exec_internal'),
      });
      expect(viaSandbox.isError, outputText(viaSandbox)).not.toBe(true);
      expect(outputText(viaSandbox)).toBe('{"ok":true}');

      await agent.get(IAgentToolPolicyService).setSessionDisabledTools(['TowerFinding']);
      const findingsDir = join(repo, '.tower/comms/findings');
      const findingsBefore = await readdir(findingsDir);
      expect(findingsBefore.length).toBeGreaterThan(0);
      const denied = await executeTool(execTool, {
        args: {
          code: `
            const r = await tower.finding({ type: 'bug', title: 't', summary: 's', details: 'd', suggested_fix: 'f' });
            console.log(JSON.stringify({ ok: r.ok, output: r.output }));
          `,
        },
        ...execContext(),
      });
      expect(denied.isError, outputText(denied)).not.toBe(true);
      expect(denied.output).toContain('"ok":false');
      expect(denied.output).toContain('disabled by the active tool policy');
      expect(await readdir(findingsDir)).toEqual(findingsBefore);
    });
  });

  it('spills truncated TowerExec output to a readable file on disk and keeps small output inline', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const execTool = agent.get(ITowerExecTool);
      const large = await executeTool(execTool, {
        args: {
          code: `
            for (let i = 0; i < 40; i++) console.log('row-' + i + '-' + 'x'.repeat(400));
            return 'FINAL-MARKER-' + 'y'.repeat(500);
          `,
        },
        ...execContext('exec_spill_large'),
      });
      const text = outputText(large);
      expect(large.isError).toBe(false);
      expect(large.truncated).toBe(true);
      expect(text).toContain('row-0-');
      expect(text).not.toContain('row-39-');
      expect(text).not.toContain('FINAL-MARKER-');
      const match = /saved to: (\S+) — use Read or Grep/.exec(text);
      expect(match).not.toBeNull();
      const outputPath = match![1]!;
      const session = agent.get(ISessionContext);
      expect(
        isTaskOutputFilePath(
          posix.normalize(outputPath),
          posix.join(session.sessionDir, 'agents', agent.get(IAgentScopeContext).agentId),
          posix,
        ),
      ).toBe(true);
      const saved = await readFile(outputPath, 'utf8');
      expect(saved).toContain(`row-0-${'x'.repeat(400)}`);
      expect(saved).toContain(`row-39-${'x'.repeat(400)}`);
      expect(saved).toContain(`return: FINAL-MARKER-${'y'.repeat(500)}`);

      const small = await executeTool(execTool, {
        args: { code: "console.log('short summary');" },
        ...execContext('exec_spill_small'),
      });
      expect(small.truncated).toBeUndefined();
      expect(outputText(small)).toBe('short summary');
    });
  });

  it('allows handover.start and handover.stop via TowerExec under the default agent profile tool policy', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const execTool = agent.get(ITowerExecTool);
      const policy = agent.get(IAgentToolPolicyService);
      const store = new TowerStore(repo);
      const registryNames = agent
        .get(IAgentToolRegistryService)
        .list()
        .map((tool) => tool.name);
      expect(registryNames).toContain('TowerExec');
      expect(registryNames).not.toContain('TowerHandoverStart');
      expect(registryNames).not.toContain('TowerHandoverStop');

      const busWarningCodes: string[] = [];
      const busSub = agent.get(IEventBus).subscribe((event) => {
        if (event.type === 'warning' && 'code' in event && typeof event.code === 'string') {
          busWarningCodes.push(event.code);
        }
      });
      const started = await executeTool(execTool, {
        args: {
          code: 'const r = await tower.handover.start({ vision: "Co-op combat polish", deliveryLevel: "commercial", boundaries: "Never push or touch schema", forbiddenScopes: ["env/**"], verifyCommands: ["pnpm run lint"], hours: 2 }); console.log(JSON.stringify({ ok: r.ok, out: r.output }));',
        },
        ...execContext('handover_start_policy'),
      });
      expect(started.isError, outputText(started)).not.toBe(true);
      expect(outputText(started)).toContain('"ok":true');
      expect(outputText(started)).not.toContain('disabled by the active tool policy');
      expect((await store.load()).handover?.vision).toBe('Co-op combat polish');
      expect(busWarningCodes).toContain('tower.handover_started');

      const stopped = await executeTool(execTool, {
        args: {
          code: 'const r = await tower.handover.stop({ reason: "converged" }); console.log(JSON.stringify({ ok: r.ok }));',
        },
        ...execContext('handover_stop_policy'),
      });
      busSub.dispose();
      expect(stopped.isError, outputText(stopped)).not.toBe(true);
      expect(outputText(stopped)).toContain('"ok":true');
      expect((await store.load()).handover).toBeUndefined();
      const savedLast = (await store.load()).lastHandover;
      expect(savedLast?.deliveryLevel).toBe('commercial');
      expect(savedLast?.boundaries).toBe('Never push or touch schema');
      expect(savedLast?.forbiddenScopes).toEqual(['env/**']);
      expect(savedLast?.verifyCommands).toEqual(['pnpm run lint']);
      expect(busWarningCodes).toContain('tower.handover_report');

      const statusAfter = await executeTool(execTool, {
        args: {
          code: 'const s = await tower.status(); console.log(JSON.stringify({ lastHandover: s.lastHandover ?? null }));',
        },
        ...execContext('handover_status_last'),
      });
      expect(statusAfter.isError, outputText(statusAfter)).not.toBe(true);
      const lastPayload = JSON.parse(
        outputText(statusAfter).slice(
          outputText(statusAfter).indexOf('{"lastHandover":'),
          outputText(statusAfter).lastIndexOf('}') + 1,
        ),
      ) as {
        lastHandover: {
          deliveryLevel?: string;
          boundaries?: string;
          forbiddenScopes?: string[];
          verifyCommands?: string[];
          hours?: number;
          vision?: string;
          inheritedMissionIds?: string[];
        } | null;
      };
      expect(lastPayload.lastHandover?.deliveryLevel).toBe('commercial');
      expect(lastPayload.lastHandover?.boundaries).toBe('Never push or touch schema');
      expect(lastPayload.lastHandover?.forbiddenScopes).toEqual(['env/**']);
      expect(lastPayload.lastHandover?.verifyCommands).toEqual(['pnpm run lint']);
      expect(lastPayload.lastHandover?.vision).toBe('Co-op combat polish');
      expect(lastPayload.lastHandover?.hours).toBe(2);
      expect(lastPayload.lastHandover?.inheritedMissionIds).toBeUndefined();

      await policy.setSessionDisabledTools(['TowerHandoverStart']);
      const denied = await executeTool(execTool, {
        args: {
          code: 'const r = await tower.handover.start({ vision: "Retry", hours: 1 }); console.log(JSON.stringify({ ok: r.ok, out: r.output }));',
        },
        ...execContext('handover_denied_policy'),
      });
      expect(denied.isError, outputText(denied)).not.toBe(true);
      expect(outputText(denied)).toContain('"ok":false');
      expect(outputText(denied)).toContain('disabled by the active tool policy');
      expect((await store.load()).handover).toBeUndefined();
      expect((await store.load()).lastHandover?.vision).toBe('Co-op combat polish');
    });
  });

  it('switches manual permission to auto once approved on handover start and restores on stop', async (context) => {
    const requestToolApproval = vi.fn(async () => ({ kind: 'approve' as const }));
    const approval = {
      _serviceBrand: undefined,
      requestToolApproval,
      resolvePermissionResolution: async () => undefined,
      formatDenyMessage: (message: string) => message,
      formatApprovalRejectionMessage: (_name: unknown, result: { decision: string }) => `denied: ${result.decision}`,
    } as unknown as IAgentToolApprovalService;

    await withTowerAgent(context, async (agent) => {
      const permissionMode = agent.get(IAgentPermissionModeService);
      const execTool = agent.get(ITowerExecTool);
      expect(permissionMode.mode).toBe('manual');

      const started = await executeTool(execTool, {
        args: {
          code: 'const r = await tower.handover.start({ vision: "Manual start", hours: 1 }); console.log(JSON.stringify({ ok: r.ok, out: r.output }));',
        },
        ...execContext('handover_manual_start'),
      });
      expect(started.isError, outputText(started)).not.toBe(true);
      expect(outputText(started)).toContain('"ok":true');
      expect(permissionMode.mode).toBe('auto');
      expect(requestToolApproval).toHaveBeenCalledTimes(1);

      const stopped = await executeTool(execTool, {
        args: {
          code: 'const r = await tower.handover.stop({ reason: "done" }); console.log(JSON.stringify({ ok: r.ok, out: r.output }));',
        },
        ...execContext('handover_manual_stop'),
      });
      expect(stopped.isError, outputText(stopped)).not.toBe(true);
      expect(outputText(stopped)).toContain('"ok":true');
      expect(permissionMode.mode).toBe('manual');
      expect(requestToolApproval).toHaveBeenCalledTimes(1);
    }, { permission: 'manual', approval });
  });
});
