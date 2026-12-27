import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { call, say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IFlagService } from '#/app/flag/flag';
import {
  ACTIVITY_LOG,
  INBOX_DIR,
  REVIEWS_DIR,
  STATE_FILE,
  targetSlug,
  TowerStore,
} from '#/features/tower/protocol/index';
import type { IEventDispatcher } from '#/state/eventDispatcher';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import {
  emitHandoverReport,
  extractHandoverSummaryExcerpt,
  parseMergeCommitsFromActivityLog,
  renderHandoverReportMarkdown,
  renderHandoverReportSummary,
} from '#/features/tower/handoverReport';
import { WarningIssued } from '#/agent/profile/profileOps';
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
  handoverDeliveryLevel,
  handoverDeliveryLevelLabel,
  handoverDeliveryLevelGuidance,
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

  it('prints business journal blocks and contract goals without field lists or nested code evidence', () => {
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
      context: id === 'M2' ? '【Bet 2 · Contract v1：门派货架可见性护栏】\n目前门派缺货导致无法补库。' : undefined,
      tasks: [
        { text: 'RED-FIRST：基线红灯探针', done: true, acceptance: true },
        { text: 'WorldCacheCreateOperationSchema 增加 itemGrants 字段校验与 Schema 导出', done: true },
      ],
      notes: [],
      blockers: [],
    });
    const vision = `愿景第一段：持续打磨世界模拟的生存动机与经济守恒。\n${'补充第二性原理标尺与玩家体验细节。'.repeat(20)}`;
    const journal = [
      '## Diagnosis (Current Gaps With Evidence)',
      '1. **缺口 #1：门派缺货时看不到外部集市真实货架，玩家采购链停滞。**',
      '   - 代码证据：playerView.ts 的 itemGrantsSchema 字段定义。',
      '',
      '## Decisions (including Declined Directions)',
      '- **2026-12-22 取舍**：暂缓给 manual.jade 设单一价带，因为同一库存跨境界价值不同。',
      '',
      '## Acceptance Contracts (Frozen Before Build)',
      '### Contract v1 — M2：门派外部集市货架可见性，让缺货门派看到真实在售货架',
      '',
      '### Contract v1 — M1：遗留联机大厅稳定性收口',
      '',
      '## Final Handoff Summary',
      '### 交付结论',
      '完成门派采购护栏与视野收口。',
      '### 合入提交链',
      '1. `bd9e8eb74` — **M2** 门派采购货架可见性护栏（`438bc51`）。',
      '### 实际运行的验证',
      '- 已实测据此冻结 M3 契约。本轮 M3 之后的门禁结果将逐条补在这里。',
    ].join('\n');

    const md = renderHandoverReportMarkdown({
      exitKind: 'agent-stop',
      generatedAtMs: Date.parse('2030-06-01T03:00:00.000Z'),
      handover: handoverFixture({
        vision,
        deliveryLevel: 'poc',
        inheritedMissionIds: ['M1'],
        preexistingMissionIds: ['M0', 'M1'],
      }),
      base: 'main',
      baseCommits: [],
      baseCommitTotal: 0,
      missions: [
        mission('M0', 'pre-closed ancient mission', 'merged'),
        mission('M1', 'inherited live mission', 'active'),
        mission('M2', 'brand new handover mission', 'merged'),
      ],
      latestReviewByBranch: new Map([
        [
          'feat/m2',
          {
            reviewer: 'r-m2',
            status: 'clean',
            merge: 'merge',
            reviewedCommit: 'abcdef0123',
          },
        ],
      ]),
      journalExcerpt: extractHandoverSummaryExcerpt(journal),
      journalMarkdown: journal,
      unreadInbox: 0,
      totalInbox: 0,
      permissionAfter: 'yolo',
      permissionRestored: true,
    });

    expect(md).toContain('交接期间新建的 mission（共 1 个');
    expect(md).toContain('接班时未完结的遗留 mission（共 1 个');
    expect(md).not.toContain('pre-closed ancient mission');
    const m2Idx = md.indexOf('`M2` 门派采购货架可见性护栏');
    const m1Idx = md.indexOf('`M1` 遗留联机大厅稳定性收口');
    expect(m2Idx).toBeGreaterThan(0);
    expect(m1Idx).toBeGreaterThan(m2Idx);
    expect(md).not.toContain('brand new handover mission');
    expect(md).toContain('完成门派采购护栏与视野收口');
    expect(md).toContain('门派外部集市货架可见性，让缺货门派看到真实在售货架');
    expect(md).toContain('门派缺货时看不到外部集市真实货架，玩家采购链停滞');
    expect(md).toContain('暂缓给 manual.jade 设单一价带');
    expect(md).toContain('独立 review `clean / merge`');
    expect(md).not.toContain('itemGrantsSchema');
    expect(md).not.toContain('WorldCacheCreateOperationSchema');
    expect(md).not.toContain('itemGrants 字段');
    expect(md).toContain('#### `M2` 门派采购货架可见性护栏（已合入）');
    expect(md).not.toContain('`M2` 契约');
    expect(md).toContain('交付级预期：PoC 原型级');
    expect(md).toContain(vision.replaceAll('\n', '\n> '));
  });

  it('extracts Final Handoff Summary by H2 prefix without cutting ### subsections or including later H2 sections', () => {
    const journal = [
      '## Handoff Draft',
      '- stale draft',
      '',
      '## Final Handoff Summary（2026-12-22 04:45 提前收口）',
      '',
      '### 交付结论',
      '真实业务交付结论，已合入 5 个任务。',
      '',
      '### 遗留风险与建议下一步',
      '1. 本地服仍在旧构建，需要重启验证。',
      '',
      '## 内部附录',
      '不应出现在速览里',
    ].join('\n');
    const excerpt = extractHandoverSummaryExcerpt(journal);
    expect(excerpt?.source).toBe('final-summary');
    expect(excerpt?.markdown).toContain('### 交付结论');
    expect(excerpt?.markdown).toContain('真实业务交付结论，已合入 5 个任务。');
    expect(excerpt?.markdown).toContain('1. 本地服仍在旧构建，需要重启验证。');
    expect(excerpt?.markdown).not.toContain('不应出现在速览里');
  });

  it('falls back to Diagnosis and Decisions top-level items when Final Handoff Summary is missing or unfilled', () => {
    const unfilledTemplate = [
      '## Diagnosis (Current Gaps With Evidence)',
      '1. 药铺库存被玩家免费采走刷金，破坏游戏经济闭环。',
      '   - 代码证据 playerView.ts 行号。',
      '',
      '## Decisions (including Declined Directions)',
      '- 暂缓给 manual.jade 设单一价带：跨境界异质定价',
      '',
      '## Handoff Draft',
      '- M218 四门禁自报全绿',
      '',
      '## Final Handoff Summary',
      '',
      '### 交付结论',
      '(Human-facing business outcome placeholder.)',
      '',
      '### 合入提交链',
      '(Numbered list placeholder.)',
    ].join('\n');
    const excerpt = extractHandoverSummaryExcerpt(unfilledTemplate);
    expect(excerpt?.source).toBe('journal-fallback');
    expect(excerpt?.markdown).toContain('药铺库存被玩家免费采走刷金');
    expect(excerpt?.markdown).toContain('暂缓给 manual.jade 设单一价带');
    expect(excerpt?.markdown).not.toContain('四门禁自报全绿');
    expect(excerpt?.markdown).not.toContain('playerView.ts');
    expect(excerpt?.markdown).not.toContain('placeholder');
  });

  it('derives mission business title and goal from context pure prose without listing field tasks', () => {
    const mission: TowerMission = {
      id: 'M3',
      title: 'Treasury Soak M3',
      slug: 'treasury-soak',
      kind: 'build',
      scope: ['src/**'],
      branch: 'feat/treasury',
      worktree: 'wt-3',
      deps: [],
      status: 'completed',
      context: '【Bet 3 · Contract v1：跨季势力金库守恒审计】\n冬季低产会导致部分小宗门金库长期净流出，影响宗门正常发放奖励。\nSchema 字段 settleTickItem 配置。',
      tasks: [{ text: 'settleTickItem Schema 字段白名单校验与导出', done: true }],
      notes: [],
      blockers: [],
    };
    const md = renderHandoverReportMarkdown({
      exitKind: 'agent-stop',
      generatedAtMs: Date.parse('2030-06-01T03:00:00.000Z'),
      handover: handoverFixture({ inheritedMissionIds: [], preexistingMissionIds: [] }),
      base: 'main',
      baseCommits: [],
      baseCommitTotal: 0,
      missions: [mission],
      latestReviewByBranch: new Map(),
      unreadInbox: 0,
      totalInbox: 0,
      permissionAfter: 'yolo',
      permissionRestored: true,
    });
    expect(md).toContain('`M3` 跨季势力金库守恒审计');
    expect(md).toContain('冬季低产会导致部分小宗门金库长期净流出');
    expect(md).not.toContain('settleTickItem');
  });

  it('keeps the TUI summary compact with conclusion and Not done while full report carries Not done, verification boundary and handover site', () => {
    const journal = [
      '## Final Handoff Summary',
      '### 交付结论',
      '门派集市已经能实时看到外部货架并完成补库闭环。',
      '### 实际运行的验证',
      '- 已运行 `pnpm test shop`：通过（exit 0）。',
      '- 未运行/未验证：`pnpm run lint` 本轮未执行。',
      '### 变更/暂缓的方向与理由',
      '- 暂缓拍卖行跨服同步：需要服务器间协议改造，超出本轮红线。',
      '### 遗留风险与建议下一步',
      '- 非主路径断网重连尚未压测。',
    ].join('\n');
    const openMission: TowerMission = {
      id: 'M1',
      title: '大厅断线重连',
      slug: 'm1',
      kind: 'build',
      scope: ['src/**'],
      branch: 'feat/reconnect',
      worktree: 'wt-1',
      deps: [],
      status: 'active',
      tasks: [{ text: 'handleSocketCloseInternal 字段重连状态机', done: false }],
      notes: [],
      blockers: ['等本地网关 mock 就绪'],
    };
    const data = {
      exitKind: 'human-message' as const,
      generatedAtMs: Date.parse('2030-06-01T03:00:00.000Z'),
      handover: handoverFixture({ verifyCommands: ['pnpm run lint'] }),
      base: 'main',
      baseTipAfter: 'bbbbbbb2',
      baseCommits: [],
      baseCommitTotal: 1,
      baseNonMergeCommitTotal: 1,
      missions: [openMission],
      latestReviewByBranch: new Map(),
      journalMarkdown: journal,
      unreadInbox: 1,
      totalInbox: 3,
      activeAgents: [
        { name: 'w-reconnect', kind: 'worker' as const, missionId: 'M1', branch: 'feat/reconnect', worktreePath: '/repo/.tower/worktrees/wt-1' },
      ],
      deferredCommands: ['git push origin feat/reconnect'],
      repeatedFrictions: [
        { count: 3, detail: 'merge blocked: no review', tip: 'abc123456', firstAt: '2030-06-01T00:00:00Z', lastAt: '2030-06-01T01:00:00Z' },
      ],
      workerNotes: '## field note\n- 本地网关端口 8123 已被占用，用 18123',
      permissionAfter: 'yolo' as const,
      permissionRestored: true,
    };
    const summary = renderHandoverReportSummary(data, '.tower/handover-reports/2030-06-01T03-00-00-human-message.md');
    expect(summary).toContain('## 交接班报告（摘要）');
    expect(summary).toContain('门派集市已经能实时看到外部货架');
    expect(summary).toContain('M1(进行中)');
    expect(summary).toContain('待批远端命令 1 条');
    expect(summary).toContain('同一状态反复撞 merge gate（≥3 次）1 处');
    expect(summary).toContain('.tower/handover-reports/2030-06-01T03-00-00-human-message.md');
    expect(summary.length).toBeLessThan(2000);
    expect(summary).not.toContain('git push origin feat/reconnect');
    expect(summary).not.toContain('/repo/.tower/worktrees/wt-1');
    expect(summary).not.toContain('handleSocketCloseInternal');

    const full = renderHandoverReportMarkdown(data);
    expect(full).toContain('### 6. 未完成 / 搁置项（Not done · 代码实测）');
    expect(full).toContain('### 7. 验证证据边界与未验证声明');
    expect(full).toContain('### 8. 待人批准的远端操作与反复撞墙信号');
    expect(full).toContain('### 9. 仍在运行的现场与接管方式');
    expect(full).toContain('暂缓拍卖行跨服同步');
    expect(full).toContain('代码未复核其真实性');
    expect(full).toContain('`pnpm run lint` 本轮未执行');
    expect(full).toContain('`git push origin feat/reconnect`');
    expect(full).toContain('/repo/.tower/worktrees/wt-1');
    expect(full).toContain('本地网关端口 8123 已被占用');
    expect(full).not.toContain('handleSocketCloseInternal');
  });

  it('parses merge commits from activity log only for the handover window and target base', () => {
    const log = [
      '2030-05-31T23:00:00.000Z tower merge branch=feat/a base=main merge_commit=old1111',
      '2030-06-01T01:00:00.000Z tower merge branch=feat/a base=other merge_commit=other99',
      '2030-06-01T02:00:00.000Z tower merge branch=feat/a base=main merge_commit=first11',
      '2030-06-01T03:00:00.000Z tower merge branch=feat/a base=main merge_commit=second2',
      '2030-06-01T03:05:00.000Z worker merge branch=feat/b base=main merge_commit=nope999',
    ].join('\n');
    const map = parseMergeCommitsFromActivityLog(log, '2030-06-01T00:00:00.000Z', 'main');
    expect(map.get('feat/a')).toBe('second2');
    expect(map.has('feat/b')).toBe(false);
  });

  it('resolves delivery level defaults, labels, and per-level discipline guidance', () => {
    expect(handoverDeliveryLevel({})).toBe('demo');
    expect(handoverDeliveryLevel({ deliveryLevel: 'poc' })).toBe('poc');
    expect(handoverDeliveryLevel({ deliveryLevel: 'commercial' })).toBe('commercial');
    expect(handoverDeliveryLevelLabel('poc')).toBe('PoC 原型级');
    expect(handoverDeliveryLevelLabel('demo')).toBe('Demo 演示级');
    expect(handoverDeliveryLevelLabel('commercial')).toBe('商业产品级');
    expect(handoverDeliveryLevelGuidance('poc')).toContain('原型简化点');
    expect(handoverDeliveryLevelGuidance('poc')).toContain('严禁描述成商业可用');
    expect(handoverDeliveryLevelGuidance('demo')).toContain('已知');
    expect(handoverDeliveryLevelGuidance('commercial')).toContain('回归');
    expect(handoverDeliveryLevelGuidance('commercial')).toContain('异常');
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

describe('handover exit report assembly', () => {
  it('reads review and worker report for late missions beyond first 60 and omits pre-closed ancient missions', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-handover-report-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.email', 'handover-test@example.com'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.name', 'Handover Test'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });

      const store = new TowerStore(repo);
      await store.init('session-handover-report-test');
      await store.plan(
        Array.from({ length: 65 }, (_, i) => ({
          title: `Ancient closed mission ${String(i + 1)}`,
          scope: [`src/m${String(i + 1)}/**`],
        })),
      );

      const statePath = store.abs(STATE_FILE);
      const rawState = JSON.parse(await readFile(statePath, 'utf8')) as {
        missions: Array<{ id: string; title: string; status: string; branch: string; context?: string; tasks: Array<{ text: string; done: boolean }> }>;
      };
      for (let i = 0; i < 64; i++) rawState.missions[i]!.status = 'merged';
      const m65 = rawState.missions[64]!;
      expect(m65.id).toBe('M65');
      m65.status = 'completed';
      m65.title = 'Regional cache host wiring';
      m65.context = '【Bet 9 · 区域遗藏主机守恒接线】\n背景细节';
      m65.tasks = [{ text: '实现遗藏认领与风化的账本托管结转', done: true }];
      await writeFile(statePath, JSON.stringify(rawState), 'utf8');

      await writeFile(
        join(store.abs(REVIEWS_DIR), `review-${targetSlug(m65.branch)}-r-m65-r1.md`),
        [
          '---',
          'date: 2030-06-01',
          'reviewer: r-m65',
          `target: ${m65.branch}`,
          'round: 1',
          'seq: 900',
          'status: clean',
          'merge: merge',
          'reviewed_commit: 5349c451f6d712bf65210c07ef8e4d4f0cb00f92',
          'mission: M65',
          '---',
          '',
          '## Decision',
          'M65 主机守恒接线完整交付：玩家认领入袋、风化和门派采购全程账本一致，不再出现资源铸造或托管漂移。',
          '修改了 itemGrantsSchema 与 cacheViewOfField 字段定义。',
          '',
        ].join('\n'),
      );
      await writeFile(
        join(store.abs(INBOX_DIR), '20300601-old-review-request.md'),
        [
          '---',
          'type: inbox',
          'message_id: msg-old',
          'from: w-old',
          'to: tower',
          'subject: review-request',
          'sent_at: 2030-06-01T00:10:00.000Z',
          'scope: M65',
          'action: complete',
          '---',
          '',
          '旧版返工前交付报告标记不应出现',
          '',
        ].join('\n'),
      );
      await writeFile(
        join(store.abs(INBOX_DIR), '20300601-new-review-request.md'),
        [
          '---',
          'type: inbox',
          'message_id: msg-new',
          'from: w-m65',
          'to: tower',
          'subject: review-request',
          'sent_at: 2030-06-01T02:00:00.000Z',
          'scope: M65',
          'action: complete',
          '---',
          '',
          'M65 最新交付报告：区域遗藏认领入袋与托管余额严格相等，浏览器真鼠标验证显示真实物产名「沉砂铁」。',
          '',
          '## 改动文件',
          '- packages/should-not-appear.ts',
          '',
        ].join('\n'),
      );
      await writeFile(
        join(store.abs('.tower/HANDOVER.md')),
        [
          '## Diagnosis (Current Gaps With Evidence)',
          '1. 玩家重放认领遗藏时名称退化，破坏事后复盘体验。',
          '',
          '## Acceptance Contracts (Frozen Before Build)',
          '### Contract v1 — M65：区域遗藏主机守恒接线，保障认领与风化账本一致',
          '',
          '## Final Handoff Summary（2030-06-01 收口）',
          '',
          '### 交付结论',
          '打通了区域遗藏精确守恒链路 FINAL-BIZ-MARKER。',
          '',
          '### 合入提交链',
          '1. `abc1234` — **M65** 遗藏认领守恒保真（`clean`）。',
          '',
          '## 内部工作记录',
          'INTERNAL-NOTES-MARKER',
          '',
        ].join('\n'),
      );
      await appendFile(
        store.abs(ACTIVITY_LOG),
        [
          `2026-01-01T00:00:00.000Z tower merge branch=${m65.branch} base=main merge_commit=old0000`,
          `2030-06-01T02:30:00.000Z tower merge branch=${m65.branch} base=main merge_commit=abc1234`,
          `2030-06-01T02:40:00.000Z tower merge branch=${m65.branch} base=other merge_commit=bad9999`,
          '',
        ].join('\n'),
      );

      const handover = handoverFixture({
        inheritedMissionIds: [],
        preexistingMissionIds: Array.from({ length: 64 }, (_, i) => `M${String(i + 1)}`),
      });
      const report = await emitHandoverReport({
        store,
        dispatcher: { dispatch: async () => undefined } as unknown as IEventDispatcher,
        agentId: 'main',
        handover,
        exitKind: 'agent-stop',
        permissionAfter: 'yolo',
        permissionRestored: true,
      });

      expect(report.markdown).toContain('FINAL-BIZ-MARKER');
      expect(report.markdown).not.toContain('INTERNAL-NOTES-MARKER');
      expect(report.markdown).toContain('交接期间新建的 mission（共 1 个）');
      expect(report.markdown).toContain('接班时未完结的遗留 mission（共 0 个）');
      expect(report.markdown).not.toContain('Ancient closed mission');
      expect(report.markdown).toContain('`M65` 遗藏认领守恒保真');
      expect(report.markdown).toContain('区域遗藏主机守恒接线，保障认领与风化账本一致');
      expect(report.markdown).toContain('玩家重放认领遗藏时名称退化，破坏事后复盘体验');
      expect(report.markdown).not.toContain('沉砂铁');
      expect(report.markdown).not.toContain('旧版返工前交付报告标记');
      expect(report.markdown).not.toContain('should-not-appear.ts');
      expect(report.markdown).toContain('`clean / merge`');
      expect(report.markdown).not.toContain('M65 主机守恒接线完整交付');
      expect(report.markdown).not.toContain('itemGrantsSchema');
      expect(report.markdown).not.toContain('cacheViewOfField');
      expect(report.markdown).toContain('merge commit `abc1234`');
      expect(report.markdown).not.toContain('old0000');
      expect(report.markdown).not.toContain('bad9999');
      expect(await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8')).toBe(report.markdown);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it('counts identical merge-gate refusals on the same tip, resets on new tip, and archives full reports per run while warning summaries stay short', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tower-handover-friction-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.email', 'handover-test@example.com'], { cwd: repo });
      await execFileAsync('git', ['config', 'user.name', 'Handover Test'], { cwd: repo });
      await writeFile(join(repo, 'README.md'), '# fixture\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
      await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });

      const store = new TowerStore(repo);
      await store.init('session-friction');
      const [mission] = await store.plan([{ title: 'Friction bet', scope: ['src/**'] }]);
      await store.addWorktree(mission!.worktree, mission!.branch, 'main');
      const wtAbs = join(repo, '.tower', 'worktrees', mission!.worktree);
      await mkdir(join(wtAbs, 'src'), { recursive: true });
      await writeFile(join(wtAbs, 'src', 'a.ts'), 'export const a = 1;\n');
      await execFileAsync('git', ['add', 'src/a.ts'], { cwd: wtAbs });
      await execFileAsync('git', ['commit', '-m', 'add a'], { cwd: wtAbs });

      const statePath = store.abs(STATE_FILE);
      const rawState = JSON.parse(await readFile(statePath, 'utf8')) as {
        missions: Array<{ id: string; status: string; tasks: Array<{ text: string; done: boolean }> }>;
      };
      rawState.missions[0]!.status = 'completed';
      rawState.missions[0]!.tasks = [{ text: '已实现基础逻辑', done: true }];
      await writeFile(statePath, JSON.stringify(rawState), 'utf8');

      const handover = handoverFixture({ verifyCommands: ['pnpm run lint'] });
      await store.startHandover(handover);

      const messages: string[] = [];
      for (let i = 0; i < 3; i++) {
        await store.merge(mission!.branch, { activeAgentIds: new Set() }).then(
          () => {
            throw new Error('expected merge to be refused by gate');
          },
          (error: unknown) => {
            messages.push(error instanceof Error ? error.message : String(error));
          },
        );
      }
      expect(messages[0]).toContain('no review');
      expect(messages[0]).not.toContain('Handover repeated-failure alert');
      expect(messages[1]).not.toContain('Handover repeated-failure alert');
      expect(messages[2]).toContain('Handover repeated-failure alert');
      expect(messages[2]).toContain('attempt #3');

      await execFileAsync('git', ['commit', '--allow-empty', '-m', 'new tip'], { cwd: wtAbs });
      await store.merge(mission!.branch, { activeAgentIds: new Set() }).then(
        () => {
          throw new Error('expected merge on new tip to be refused');
        },
        (error: unknown) => {
          expect(error instanceof Error ? error.message : String(error)).not.toContain('Handover repeated-failure alert');
        },
      );

      await store.recordHandoverDeferredCommand({ command: 'git push origin main', cwd: repo, actor: 'w1' });
      await store.appendHandoverNote({
        author: 'w1',
        kind: 'dead-end',
        text: '试过直接跳过 review 合并被 no-review 拦下，必须先跑独立评审',
      });
      await store.stopHandover('converged', { byUser: true });

      const warnings: string[] = [];
      const dispatcher = {
        dispatch: async (event: unknown) => {
          if (event instanceof WarningIssued) warnings.push(event.message);
        },
      } as unknown as IEventDispatcher;

      const first = await emitHandoverReport({
        store,
        dispatcher,
        agentId: 'main',
        handover,
        exitKind: 'agent-stop',
        permissionAfter: 'yolo',
        permissionRestored: true,
      });
      const second = await emitHandoverReport({
        store,
        dispatcher,
        agentId: 'main',
        handover,
        exitKind: 'agent-stop',
        permissionAfter: 'yolo',
        permissionRestored: true,
      });

      expect(first.savedPath).toBeDefined();
      expect(second.savedPath).toBeDefined();
      expect(second.savedPath).not.toBe(first.savedPath);
      expect(await readdir(join(repo, '.tower', 'handover-reports'))).toHaveLength(2);
      expect(await readFile(join(repo, second.savedPath!), 'utf8')).toBe(second.markdown);
      expect(await readFile(join(repo, '.tower', 'HANDOVER-REPORT.md'), 'utf8')).toBe(second.markdown);

      expect(second.markdown).toContain('### 6. 未完成 / 搁置项');
      expect(second.markdown).toContain('### 7. 验证证据边界与未验证声明');
      expect(second.markdown).toContain('### 8. 待人批准的远端操作与反复撞墙信号');
      expect(second.markdown).toContain('`git push origin main`');
      expect(second.markdown).toContain('试过直接跳过 review 合并被 no-review 拦下');
      expect(second.summary).toContain('同一状态反复撞 merge gate（≥3 次）1 处');

      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain('## 交接班报告（摘要）');
      expect(warnings[1]).toContain(second.savedPath!);
      for (const warning of warnings) {
        expect(warning).not.toContain('禁改路径红线（merge gate 强制）');
        expect(warning).not.toContain('git push origin main');
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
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

          fakeModel.script(say('先盘点当前在跑任务，再一次收集完交接契约。'));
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
          expect(injectionText).toContain('lastHandover');
          expect(injectionText).toContain('沿用上次红线（默认）');
          expect(injectionText).toContain('沿用上次的默认');
          expect(injectionText).toContain('exactly these 4 questions');
          expect(injectionText).toContain('Q3 header `"交付级"`');
          expect(injectionText).toContain('Q4 header `"时长"`');
          expect(injectionText).toContain('商业产品级');
          expect(injectionText).toContain('PoC 原型级');
          expect(injectionText).not.toContain('exactly these 3 questions');
          expect(injectionText).toContain('Start timing (`startAt`');
          expect(injectionText).not.toContain('header `"确认交接"`');
          expect(injectionText).not.toContain('"确认开始交接"');
          expect(injectionText).not.toContain('"确认按预约时间开始交接"');
          expect(injectionText).toContain('NO confirmation card and NO second AskUserQuestion');
          expect(injectionText).toContain('skip AskUserQuestion entirely');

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
          expect(activeState.handover?.deliveryLevel).toBe('demo');
          expect(agent.get(IAgentPermissionModeService).mode).toBe('auto');
          const journalText = await readFile(join(repo, '.tower', 'HANDOVER.md'), 'utf8');
          expect(journalText).toContain('Make co-op readable and fun');
          expect(journalText).toContain('## Meta Goal & Domain Principles');
          expect(journalText).toContain('## Acceptance Contracts (Frozen Before Build)');
          expect(journalText).toContain('## Final Handoff Summary');

          const requestsAfterStart = fakeModel.requests('main');
          const lastStartRequest = requestsAfterStart[requestsAfterStart.length - 1]!;
          const startPromptText = lastStartRequest.view.messages.map((m) => m.text).join('\n');
          expect(startPromptText).toContain('Handover mode is active');
          expect(startPromptText).toContain('Make co-op readable and fun');
          expect(startPromptText).toContain('NON-BINDING HINTS');
          expect(startPromptText).toContain('External entropy');
          expect(startPromptText).toContain('reference only');
          expect(startPromptText).toContain('Take over the live board first');
          expect(startPromptText).toContain('产物交付级');
          expect(startPromptText).toContain('Demo 演示级');

          fakeModel.script(say('交接简报：已退出，做了这些……'));
          const exitNoticeMarker = '[Handover mode (交接状态) ended — human message received.';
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
