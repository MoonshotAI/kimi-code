import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { WarningIssued } from '#/agent/profile/profileOps';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { IEventDispatcher } from '#/state/eventDispatcher';

import { TOWER_NAME, TOWER_ROOT, tryGit, type TowerMission, type TowerStore } from './protocol/index';
import type { TowerHandoverState } from './protocol/types';

export const HANDOVER_REPORT_FILE = 'HANDOVER-REPORT.md';
export const HANDOVER_REPORT_WARNING_CODE = 'tower.handover_report';
export const HANDOVER_STARTED_WARNING_CODE = 'tower.handover_started';
export const HANDOVER_REPORT_MARKER = '<!-- handover-report -->';

export type HandoverExitKind = 'human-message' | 'agent-stop' | 'timeout-closing' | 'tower-off';

export interface HandoverReportReviewSummary {
  readonly reviewer: string;
  readonly status: string;
  readonly merge: string;
  readonly reviewedCommit: string;
}

export interface HandoverReportData {
  readonly exitKind: HandoverExitKind;
  readonly generatedAtMs: number;
  readonly handover: TowerHandoverState;
  readonly base: string;
  readonly baseTipAfter?: string;
  readonly baseCommits: readonly string[];
  readonly baseCommitTotal: number;
  readonly missions: readonly TowerMission[];
  readonly latestReviewByBranch: ReadonlyMap<string, HandoverReportReviewSummary>;
  readonly unreadInbox: number;
  readonly totalInbox: number;
  readonly runningAgentCount?: number;
  readonly permissionAfter: PermissionMode;
  readonly permissionRestored: boolean;
}

const EXIT_KIND_LABELS: Record<HandoverExitKind, string> = {
  'human-message': '人类发来消息（立即退出交接）',
  'agent-stop': '主控主动调用 handover.stop 收工',
  'timeout-closing': '时间预算与收官宽限耗尽（自动退出）',
  'tower-off': '退出 Tower 模式时一并退出交接',
};

function shortSha(sha: string | undefined): string {
  return sha === undefined || sha.length === 0 ? '(unknown)' : sha.slice(0, 7);
}

function clipOneLine(text: string, max = 160): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length <= max ? single : `${single.slice(0, max - 1)}…`;
}

function isClosedStatus(mission: TowerMission): boolean {
  return mission.status === 'merged' || mission.status === 'abandoned';
}

function renderMissionLine(
  mission: TowerMission,
  review: HandoverReportReviewSummary | undefined,
): string {
  const totalTasks = mission.tasks.filter((task) => task.dropped !== true).length;
  const doneTasks = mission.tasks.filter((task) => task.done).length;
  const reviewText =
    review === undefined
      ? '无评审记录'
      : `review ${review.status} / ${review.merge} by ${review.reviewer}@${shortSha(review.reviewedCommit)}`;
  const blockers = mission.blockers.length > 0 ? `；blockers ${String(mission.blockers.length)}` : '';
  const artifacts =
    mission.keyArtifacts !== undefined && mission.keyArtifacts.length > 0
      ? `；产物 ${mission.keyArtifacts.slice(0, 5).map((p) => `\`${p}\``).join('、')}`
      : '';
  return `- \`${mission.id}\` **${mission.status}** ${clipOneLine(mission.title, 80)}（分支 \`${mission.branch}\`，任务 ${String(doneTasks)}/${String(totalTasks)}${blockers}；${reviewText}${artifacts}）`;
}

export function renderHandoverReportMarkdown(data: HandoverReportData): string {
  const startedMs = Date.parse(data.handover.startedAt);
  const durationMin = Number.isFinite(startedMs)
    ? Math.max(0, Math.round((data.generatedAtMs - startedMs) / 60_000))
    : 0;
  const hoursText = `${Math.floor(durationMin / 60)}h ${String(durationMin % 60)}m`;
  const counts: Record<string, number> = {};
  for (const mission of data.missions) {
    counts[mission.status] = (counts[mission.status] ?? 0) + 1;
  }
  const countLine = ['merged', 'abandoned', 'completed', 'active', 'blocked', 'paused', 'planned']
    .filter((status) => (counts[status] ?? 0) > 0)
    .map((status) => `${status} ${String(counts[status])}`)
    .join(' · ') || '(no missions)';

  const commitLines =
    data.baseCommits.length === 0
      ? ['- 交接期间 base 分支没有新增提交。']
      : [
          `- base 分支共新增 **${String(data.baseCommitTotal)}** 个提交（列出前 ${String(data.baseCommits.length)} 条）：`,
          ...data.baseCommits.map((line) => {
            const tab = line.indexOf('\t');
            return tab === -1 ? `  - \`${line}\`` : `  - \`${line.slice(0, tab)}\` ${line.slice(tab + 1)}`;
          }),
        ];

  const verifyCommands = data.handover.verifyCommands ?? [];
  const verifyLines =
    verifyCommands.length === 0
      ? ['- （charter 未声明固定 verifyCommands）']
      : verifyCommands.map((command) => `  - \`${command}\``);
  const forbidden = data.handover.forbiddenScopes ?? [];
  const forbiddenText = forbidden.length === 0 ? '（无额外路径红线）' : forbidden.map((g) => `\`${g}\``).join('、');

  let missionLines: string[];
  if (data.handover.inheritedMissionIds === undefined) {
    const missionDetails = data.missions.filter((mission) => mission.status !== 'planned' || mission.tasks.length > 0).slice(0, 30);
    missionLines =
      missionDetails.length === 0
        ? ['- （未创建 mission）']
        : missionDetails.map((mission) => renderMissionLine(mission, data.latestReviewByBranch.get(mission.branch)));
  } else {
    const inheritedIds = new Set(data.handover.inheritedMissionIds);
    const inheritedMissions = data.missions
      .filter((mission) => inheritedIds.has(mission.id))
      .map((mission, index) => ({ mission, index }))
      .toSorted((a, b) => {
        const closedDelta = Number(isClosedStatus(a.mission)) - Number(isClosedStatus(b.mission));
        return closedDelta !== 0 ? closedDelta : a.index - b.index;
      })
      .map((entry) => entry.mission);
    const newMissions = data.missions.filter((mission) => !inheritedIds.has(mission.id));
    missionLines = [
      `- 接班时板上已有的 mission（共 ${String(inheritedMissions.length)} 个，未完结优先列出前 20）：`,
      ...(inheritedMissions.length === 0
        ? ['  - （无）']
        : inheritedMissions.slice(0, 20).map((mission) => `  ${renderMissionLine(mission, data.latestReviewByBranch.get(mission.branch))}`)),
      `- 交接期间新建的 mission（共 ${String(newMissions.length)} 个，列出前 20）：`,
      ...(newMissions.length === 0
        ? ['  - （无）']
        : newMissions.slice(0, 20).map((mission) => `  ${renderMissionLine(mission, data.latestReviewByBranch.get(mission.branch))}`)),
    ];
  }

  const runningText =
    data.runningAgentCount === undefined ? '见普通 Tower roster' : `${String(data.runningAgentCount)} 个`;

  return [
    HANDOVER_REPORT_MARKER,
    '## 交接班报告（代码生成 · 非模型撰写）',
    '',
    `- 退出原因：${EXIT_KIND_LABELS[data.exitKind]}`,
    `- 时段：${data.handover.startedAt} → ${new Date(data.generatedAtMs).toISOString()}（约 ${hoursText}，原定截止 ${data.handover.deadlineAt}）`,
    `- 权限模式：${data.permissionRestored ? `已恢复为 \`${data.permissionAfter}\`` : `当前为 \`${data.permissionAfter}\`（原模式 \`${data.handover.permissionModeBefore}\`）`}；普通 Tower 保持开启`,
    '',
    `### 1. Git 实测合入结果（${data.base} 分支）`,
    '',
    `- base 分支 HEAD：\`${shortSha(data.baseTipAfter)}\`（交接开始时 \`${shortSha(data.handover.baseTipAtStart)}\`）`,
    ...commitLines,
    '',
    '### 2. Charter 与验证命令',
    '',
    `- 愿景：${clipOneLine(data.handover.vision, 240)}`,
    `- 禁改路径红线（merge gate 强制）：${forbiddenText}`,
    '- 声明的基线验证命令（charter `verifyCommands`）：',
    ...verifyLines,
    '- 说明：上方只列出声明过的验证命令，不代表每条都已跑过；实际执行与退出码以会话工具调用记录和下方手记证据为准。',
    '',
    '### 3. Mission 协议结果汇总',
    '',
    `- 状态计数：${countLine}`,
    ...missionLines,
    '',
    '### 4. 现场与模型手记索引',
    '',
    `- 结束时仍在运行的 agent：${runningText}（普通 Tower 保留在途 worker，不强制杀死）；inbox 未读 ${String(data.unreadInbox)} / ${String(data.totalInbox)}`,
    '- 方向取舍、否决理由与验证说明见 `.tower/HANDOVER.md`（主控手记，属模型自述，请对照上方 Git 与协议数据复核）。',
    '',
  ].join('\n');
}

export interface EmitHandoverReportInput {
  readonly store: TowerStore;
  readonly dispatcher: IEventDispatcher;
  readonly agentId: string;
  readonly handover: TowerHandoverState;
  readonly exitKind: HandoverExitKind;
  readonly permissionAfter: PermissionMode;
  readonly permissionRestored: boolean;
  readonly runningAgentCount?: number;
}

export async function emitHandoverReport(
  input: EmitHandoverReportInput,
): Promise<{ markdown: string; savedPath?: string }> {
  const store = input.store;
  const state = await store.load().catch(() => undefined);
  const base = state?.base ?? '(unknown)';
  const baseTipAfter =
    state === undefined
      ? undefined
      : (await tryGit(store.repoRoot, ['rev-parse', base])) ?? undefined;
  let baseCommits: string[] = [];
  let baseCommitTotal = 0;
  const baseTipAtStart = input.handover.baseTipAtStart;
  if (baseTipAtStart !== undefined && baseTipAfter !== undefined && baseTipAtStart !== baseTipAfter) {
    const range = `${baseTipAtStart}..${baseTipAfter}`;
    const countRaw = await tryGit(store.repoRoot, ['rev-list', '--count', range]);
    const parsedCount = Number.parseInt(countRaw ?? '', 10);
    baseCommitTotal = Number.isFinite(parsedCount) ? parsedCount : 0;
    const logRaw = await tryGit(store.repoRoot, ['log', '--format=%h%x09%s', '-n', '20', range]);
    baseCommits = (logRaw ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (baseCommitTotal === 0) baseCommitTotal = baseCommits.length;
  }

  const latestReviewByBranch = new Map<string, HandoverReportReviewSummary>();
  const missions = state?.missions ?? [];
  await Promise.all(
    missions.slice(0, 60).map(async (mission) => {
      if (mission.kind === 'survey' || mission.status === 'planned') return;
      const reviews = await store.reviewsFor(mission.branch).catch(() => []);
      const latest = reviews.at(-1);
      if (latest !== undefined) {
        latestReviewByBranch.set(mission.branch, {
          reviewer: latest.reviewer,
          status: latest.status,
          merge: latest.merge,
          reviewedCommit: latest.reviewedCommit,
        });
      }
    }),
  );
  const inbox = await store.inboxCounts(TOWER_NAME).catch(() => ({ unread: 0, total: 0 }));

  const data: HandoverReportData = {
    exitKind: input.exitKind,
    generatedAtMs: Date.now(),
    handover: input.handover,
    base,
    ...(baseTipAfter === undefined ? {} : { baseTipAfter }),
    baseCommits,
    baseCommitTotal,
    missions,
    latestReviewByBranch,
    unreadInbox: inbox.unread,
    totalInbox: inbox.total,
    ...(input.runningAgentCount === undefined ? {} : { runningAgentCount: input.runningAgentCount }),
    permissionAfter: input.permissionAfter,
    permissionRestored: input.permissionRestored,
  };
  const markdown = renderHandoverReportMarkdown(data);

  const relPath = join(TOWER_ROOT, HANDOVER_REPORT_FILE);
  const absPath = store.abs(relPath);
  let savedPath: string | undefined;
  try {
    await mkdir(dirname(absPath), { recursive: true });
    await writeFile(absPath, markdown, 'utf8');
    savedPath = relPath;
  } catch {}

  await input.dispatcher
    .dispatch(
      new WarningIssued({
        agentId: input.agentId,
        code: HANDOVER_REPORT_WARNING_CODE,
        message: markdown,
      }),
    )
    .catch(() => undefined);

  return { markdown, ...(savedPath === undefined ? {} : { savedPath }) };
}
