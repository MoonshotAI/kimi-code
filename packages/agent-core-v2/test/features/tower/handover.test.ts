import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { call, say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IFlagService } from '#/app/flag/flag';
import { TowerStore } from '#/features/tower/protocol/index';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { renderHandoverReportMarkdown } from '#/features/tower/handoverReport';
import type { TowerHandoverState, TowerMission, TowerReviewInfo } from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import {
  allowsHandoverMinorNotesMerge,
  isHandoverReviewBudgetExhausted,
  isTowerReviewVerdictAllowed,
} from '#/features/tower/protocol/handoverPolicy';
import {
  isHandoverClosing,
  isHandoverWorkerSpawnAllowed,
  isHumanPromptOrigin,
  handoverPhase,
  handoverProgressFingerprint,
} from '#/features/tower/handover';

import { appService, testkitAgentFixtures } from '../../harness';
import { stubFlag } from '../../app/flag/stubs';

const execFileAsync = promisify(execFile);

afterEach(() => {
  _setTowerFeatureAssembledForTests(undefined);
});

function handoverFixture(overrides: Partial<TowerHandoverState> = {}): TowerHandoverState {
  return {
    vision: 'Vision',
    boundaries: 'Bounds',
    directions: [],
    startedAt: new Date(Date.parse('2030-06-01T00:00:00.000Z')).toISOString(),
    deadlineAt: new Date(Date.parse('2030-06-01T08:00:00.000Z')).toISOString(),
    permissionModeBefore: 'yolo',
    ...overrides,
  };
}

describe('handover pure rules', () => {
  it('classifies only human prompt origins as human input', () => {
    expect(isHumanPromptOrigin({ kind: 'user' })).toBe(true);
    expect(
      isHumanPromptOrigin({
        kind: 'plugin_command',
        activationId: 'a1',
        pluginId: 'p1',
        commandName: 'tower',
        trigger: 'user-slash',
      }),
    ).toBe(true);
    expect(isHumanPromptOrigin({ kind: 'skill_activation', activationId: 'a1', skillName: 's', trigger: 'user-slash' })).toBe(true);
    expect(isHumanPromptOrigin({ kind: 'skill_activation', activationId: 'a1', skillName: 's', trigger: 'model-tool' })).toBe(false);
    expect(isHumanPromptOrigin({ kind: 'injection', variant: 'tower_inbox' })).toBe(false);
    expect(isHumanPromptOrigin({ kind: 'system_trigger', name: 'tower_handover' })).toBe(false);
    expect(isHumanPromptOrigin({ kind: 'cron_job', jobId: 'j1', cron: '* * * * *', recurring: true, coalescedCount: 1, stale: false })).toBe(false);
    expect(isHumanPromptOrigin(undefined)).toBe(false);
  });

  it('computes phases, worker spawn allowance, and review rules from the charter', () => {
    const handover = handoverFixture();
    expect(handoverPhase(handover, Date.parse('2030-06-01T07:59:59.000Z'))).toBe('running');
    expect(handoverPhase(handover, Date.parse('2030-06-01T08:00:00.000Z'))).toBe('closing');
    expect(isHandoverWorkerSpawnAllowed(handover, Date.parse('2030-06-01T07:59:59.000Z'))).toBe(true);
    expect(isHandoverWorkerSpawnAllowed(handover, Date.parse('2030-06-01T08:00:00.000Z'))).toBe(false);
    expect(isHandoverWorkerSpawnAllowed(undefined, Date.parse('2031-01-01T00:00:00.000Z'))).toBe(true);

    expect(allowsHandoverMinorNotesMerge('build', handover, { status: 'p2-1items', merge: 'merge' })).toBe(true);
    expect(allowsHandoverMinorNotesMerge('build', handover, { status: 'p2-1items', merge: 'hold' })).toBe(false);
    expect(allowsHandoverMinorNotesMerge('build', handover, { status: 'p1-1items', merge: 'merge' })).toBe(false);
    expect(allowsHandoverMinorNotesMerge('artifact', handover, { status: 'p2-1items', merge: 'merge' })).toBe(false);
    expect(allowsHandoverMinorNotesMerge('build', undefined, { status: 'p2-1items', merge: 'merge' })).toBe(false);

    const startMs = Date.parse(handover.startedAt);
    const reviewAt = (offsetMs: number, reviewer: string): TowerReviewInfo => ({
      reviewer,
      target: 'feat/x',
      round: 1,
      status: 'clean',
      merge: 'merge',
      reviewedCommit: 'abcdef0123456789',
      date: '2030-06-01',
      file: `${reviewer}.md`,
      mtimeMs: startMs + offsetMs,
      seq: offsetMs,
      mission: 'M1',
    });
    const reviews = [
      reviewAt(-50, 'before-handover-1'),
      reviewAt(-10, 'before-handover-2'),
      ...Array.from({ length: 5 }, (_, i) => reviewAt(100 + i, `fresh-${String(i)}`)),
    ];
    expect(isHandoverReviewBudgetExhausted(reviews.slice(0, 4), handover)).toBe(false);
    expect(isHandoverReviewBudgetExhausted(reviews, handover)).toBe(true);

    expect(isTowerReviewVerdictAllowed('build', handover, 'tower')).toBe(false);
    expect(isTowerReviewVerdictAllowed('build', handover, 'independent-reviewer')).toBe(true);
    expect(isTowerReviewVerdictAllowed('artifact', handover, 'tower')).toBe(true);
    expect(isTowerReviewVerdictAllowed('build', undefined, 'tower')).toBe(true);
    expect(isHandoverClosing(handover, Date.parse('2030-06-01T08:00:00.000Z'))).toBe(true);
  });

  it('renders deterministic structured exit report markdown purely from supplied data', () => {
    const md = renderHandoverReportMarkdown({
      exitKind: 'human-message',
      generatedAtMs: Date.parse('2030-06-01T02:00:00.000Z'),
      handover: handoverFixture({
        forbiddenScopes: ['drizzle/**'],
        verifyCommands: ['pnpm run lint', 'pnpm run test'],
      }),
      base: 'main',
      baseTipAfter: 'bbbbbbb111',
      baseCommits: ['aaaaaaa1\tfeat: ship co-op'],
      baseCommitTotal: 1,
      missions: [],
      latestReviewByBranch: new Map(),
      unreadInbox: 2,
      totalInbox: 5,
      runningAgentCount: 1,
      permissionAfter: 'yolo',
      permissionRestored: true,
    });
    expect(md).toContain('<!-- handover-report -->');
    expect(md).toContain('代码生成');
    expect(md).toContain('`aaaaaaa1` feat: ship co-op');
    expect(md).toContain('`pnpm run test`');
    expect(md).toContain('`drizzle/**`');
    expect(md).toContain('已恢复为 `yolo`');
    expect(md).not.toContain('HANDOVER.md 模型撰写');
  });

  it('splits inherited missions from handover-created missions in report section 3', () => {
    const mission = (id: string, title: string, status: TowerMission['status']): TowerMission => ({
      id,
      title,
      slug: id.toLowerCase(),
      kind: 'build',
      scope: ['src/**'],
      branch: `feat/${id.toLowerCase()}`,
      worktree: `wt-${id}`,
      deps: [],
      status,
      tasks: [{ text: 't1', done: status === 'merged' }],
      notes: [],
      blockers: [],
    });
    const md = renderHandoverReportMarkdown({
      exitKind: 'agent-stop',
      generatedAtMs: Date.parse('2030-06-01T03:00:00.000Z'),
      handover: handoverFixture({ inheritedMissionIds: ['M0', 'M1'] }),
      base: 'main',
      baseCommits: [],
      baseCommitTotal: 0,
      missions: [
        mission('M0', 'pre-closed mission', 'merged'),
        mission('M1', 'inherited live mission', 'active'),
        mission('M2', 'brand new handover mission', 'completed'),
      ],
      latestReviewByBranch: new Map(),
      unreadInbox: 0,
      totalInbox: 0,
      permissionAfter: 'yolo',
      permissionRestored: true,
    });

    expect(md).toContain('接班时板上已有的 mission（共 2 个');
    expect(md).toContain('交接期间新建的 mission（共 1 个');
    const m1Idx = md.indexOf('inherited live mission');
    const m0Idx = md.indexOf('pre-closed mission');
    const m2Idx = md.indexOf('brand new handover mission');
    expect(m1Idx).toBeGreaterThan(0);
    expect(m0Idx).toBeGreaterThan(m1Idx);
    expect(m2Idx).toBeGreaterThan(m0Idx);
  });

  it('measures progress from mission completion and branch commits rather than notes or journal churn', () => {
    const branch = 'feat/handover-bet';
    const baseState = {
      version: 1 as const,
      base: 'main',
      mode: 'branch' as const,
      createdAt: new Date(0).toISOString(),
      roster: { agents: [] },
      missions: [
        {
          id: 'M1',
          title: 'Bet',
          slug: 'bet',
          kind: 'build' as const,
          branch,
          worktree: 'wt-1',
          deps: [],
          scope: ['src/**'],
          status: 'active' as const,
          tasks: [{ text: 't1', done: false }],
          notes: ['first note'],
          blockers: [],
        },
      ],
    };
    const tips = new Map<string, string | undefined>([[branch, 'aaa111']]);
    const before = handoverProgressFingerprint(baseState, tips);

    const afterNotesOnly = handoverProgressFingerprint(
      { ...baseState, missions: [{ ...baseState.missions[0]!, notes: ['rewritten note wording'] }] },
      new Map(tips),
    );
    expect(afterNotesOnly).toBe(before);

    const afterTipChange = handoverProgressFingerprint(
      baseState,
      new Map<string, string | undefined>([[branch, 'bbb222']]),
    );
    expect(afterTipChange).not.toBe(before);

    const afterTaskDone = handoverProgressFingerprint(
      { ...baseState, missions: [{ ...baseState.missions[0]!, tasks: [{ text: 't1', done: true }] }] },
      tips,
    );
    expect(afterTaskDone).not.toBe(before);
  });
});

describe('handover engine session flow', () => {
  it('receives /tower handover as a short user message and delivers the collection playbook via hidden injection', async (context) => {
    _setTowerFeatureAssembledForTests(true);
    const repo = await mkdtemp(join(tmpdir(), 'tower-handover-collect-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.email', 'handover-test@example.com'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.name', 'Handover Test'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });

      const fixtures = testkitAgentFixtures(
        appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
        { cwd: repo, initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } } },
      );

      await fixtures.model(context, async (fakeModel) => {
        await fixtures.agent({ model: fakeModel }, async (agent) => {
          agent.configure({
            modelCapabilities: {
              image_in: false,
              video_in: false,
              audio_in: false,
              thinking: false,
              tool_use: true,
              dynamically_loaded_tools: true,
              maxContextSize: 128_000,
            },
          });
          await agent.restorePersisted();
          await agent.rpc.setPermission({ mode: 'yolo' });
          await agent.get(IAgentTowerService).enter();

          const store = new TowerStore(repo);
          await store.init(agent.get(ISessionContext).sessionId);
          await store.plan([{ title: 'In-flight co-op lobby', scope: ['src/**'] }]);

          fakeModel.script(say('先盘点当前在跑任务，再和你确认交接契约。'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: '/tower handover 优先联机' }] });
          await agent.untilTurnEnd();

          const history = agent.get(IAgentLoopService).history();
          const userMessages = history.filter((message) => message.origin?.kind === 'user');
          const lastUserText = userMessages
            .at(-1)!
            .content.map((part) => (part.type === 'text' ? part.text : ''))
            .join('');
          expect(lastUserText).toBe('/tower handover 优先联机');

          const hiddenInjections = history.filter(
            (message) => message.origin?.kind === 'injection' && message.origin.variant === 'tower_mode',
          );
          const injectionText = hiddenInjections
            .flatMap((message) => message.content.map((part) => (part.type === 'text' ? part.text : '')))
            .join('\n');
          expect(injectionText).toContain('Q1 header');
          expect(injectionText).toContain('接着当前目标和在跑任务推进（默认）');
          expect(injectionText).toContain('NEVER generic unrelated feature ideas when tasks are already running');

          const requests = fakeModel.requests('main');
          const lastRequestText = requests
            .at(-1)!
            .view.messages.map((message) => message.text)
            .join('\n');
          expect(lastRequestText).toContain('Q1 header');
          expect(lastUserText.length).toBeLessThan(40);
          expect((await store.load()).handover).toBeUndefined();
        });
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('runs handover via TowerExec, injects charter context, and exits immediately with permission restored when the human sends any message', async (context) => {
    _setTowerFeatureAssembledForTests(true);
    const repo = await mkdtemp(join(tmpdir(), 'tower-handover-session-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.email', 'handover-test@example.com'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.name', 'Handover Test'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });

      const fixtures = testkitAgentFixtures(
        appService(
          IFlagService,
          stubFlag((id) => id === TOWER_FLAG_ID),
        ),
        { cwd: repo, initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } } },
      );

      await fixtures.model(context, async (fakeModel) => {
        await fixtures.agent({ model: fakeModel }, async (agent) => {
          agent.configure({
            modelCapabilities: {
              image_in: false,
              video_in: false,
              audio_in: false,
              thinking: false,
              tool_use: true,
              dynamically_loaded_tools: true,
              maxContextSize: 128_000,
            },
          });
          await agent.restorePersisted();
          await agent.rpc.setPermission({ mode: 'yolo' });
          const tower = agent.get(IAgentTowerService);
          const entered = await tower.enter();
          expect(entered.entered).toBe(true);
          const store = new TowerStore(repo);
          await store.init(agent.get(ISessionContext).sessionId);

          fakeModel.script(
            call('TowerExec', {
              code: 'return await tower.handover.start({ vision: "Make co-op readable and fun", boundaries: "No push or deploy", verifyCommands: ["pnpm run lint", "pnpm run test"], hours: 8 });',
            }),
            say('Handover is running now.'),
          );
          await agent.rpc.prompt({ input: [{ type: 'text', text: '/tower handover confirmed' }] });
          await agent.untilTurnEnd();

          const activeState = await store.load();
          expect(activeState.handover?.vision).toBe('Make co-op readable and fun');
          expect(agent.get(IAgentPermissionModeService).mode).toBe('auto');
          const journalText = await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8');
          expect(journalText).toContain('Make co-op readable and fun');
          expect(journalText).toContain('## Meta Goal & Domain Principles');
          expect(journalText).toContain('## Acceptance Contracts (Frozen Before Build)');

          const requestsAfterStart = fakeModel.requests('main');
          const lastStartRequest = requestsAfterStart[requestsAfterStart.length - 1]!;
          const startPromptText = lastStartRequest.view.messages.map((m) => m.text).join('\n');
          expect(startPromptText).toContain('Handover mode is active');
          expect(startPromptText).toContain('Make co-op readable and fun');
          expect(startPromptText).toContain('NON-BINDING HINTS');
          expect(startPromptText).toContain('External entropy');
          expect(startPromptText).toContain('reference only');
          expect(startPromptText).toContain('Take over the live board first');

          fakeModel.script(say('交接简报：已退出，做了这些……'));
          const exitNoticeMarker = '[Handover mode (交接模式) ended — human message received.';
          const countExitNotices = (text: string): number => text.split(exitNoticeMarker).length - 1;

          const requestCountBeforeHuman = fakeModel.requests('main').length;
          await agent.rpc.prompt({ input: [{ type: 'text', text: '我睡醒了，现在进展如何？' }] });
          await agent.untilTurnEnd();

          expect((await store.load()).handover).toBeUndefined();
          expect(agent.get(IAgentPermissionModeService).mode).toBe('yolo');
          expect(tower.isActive).toBe(true);
          const exitReport = await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8');
          expect(exitReport).toContain('代码生成');
          expect(exitReport).toContain('人类发来消息');
          expect(exitReport).toContain('`pnpm run test`');

          const humanRequests = fakeModel.requests('main').slice(requestCountBeforeHuman);
          const humanTurnRequest = humanRequests.find((request) =>
            request.view.messages.map((m) => m.text).join('\n').includes('我睡醒了，现在进展如何？'),
          );
          expect(humanTurnRequest).toBeDefined();
          const humanPromptText = humanTurnRequest!.view.messages.map((m) => m.text).join('\n');
          expect(countExitNotices(humanPromptText)).toBe(1);
          expect(humanPromptText).toContain('Do NOT call tower.handover.stop');

          fakeModel.script(say('正常对话'));
          const requestCountBeforeNext = fakeModel.requests('main').length;
          await agent.rpc.prompt({ input: [{ type: 'text', text: '继续普通 Tower 对话' }] });
          await agent.untilTurnEnd();
          const nextRequests = fakeModel.requests('main').slice(requestCountBeforeNext);
          expect(nextRequests[0]!.view.messages.map((m) => m.text).join('\n')).toContain('继续普通 Tower 对话');
          for (const request of nextRequests) {
            const promptText = request.view.messages.map((m) => m.text).join('\n');
            expect(countExitNotices(promptText)).toBe(1);
          }
        });
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
