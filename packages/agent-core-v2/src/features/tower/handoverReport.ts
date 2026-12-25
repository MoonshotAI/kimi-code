import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { WarningIssued } from '#/agent/profile/profileOps';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { IEventDispatcher } from '#/state/eventDispatcher';

import {
  ACTIVITY_LOG,
  TOWER_NAME,
  TOWER_ROOT,
  WORKTREES_DIR,
  tryGit,
  type TowerHandoverFriction,
  type TowerMission,
  type TowerStore,
} from './protocol/index';
import type { TowerHandoverState } from './protocol/types';
import {
  HANDOVER_JOURNAL_FILE,
  handoverDeliveryLevel,
  handoverDeliveryLevelLabel,
  handoverDeliveryLevelShortRule,
} from './handover';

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

export interface HandoverJournalExcerpt {
  readonly source: 'final-summary' | 'journal-fallback';
  readonly markdown: string;
}

export interface HandoverActiveAgentItem {
  readonly name: string;
  readonly kind: 'worker' | 'reviewer';
  readonly missionId?: string;
  readonly branch?: string;
  readonly worktreePath?: string;
}

export interface HandoverReportData {
  readonly exitKind: HandoverExitKind;
  readonly generatedAtMs: number;
  readonly handover: TowerHandoverState;
  readonly base: string;
  readonly baseTipAfter?: string;
  readonly baseCommits: readonly string[];
  readonly baseCommitTotal: number;
  readonly baseNonMergeCommitTotal?: number;
  readonly missions: readonly TowerMission[];
  readonly latestReviewByBranch: ReadonlyMap<string, HandoverReportReviewSummary>;
  readonly mergeCommitByBranch?: ReadonlyMap<string, string>;
  readonly journalExcerpt?: HandoverJournalExcerpt;
  readonly journalMarkdown?: string;
  readonly unreadInbox: number;
  readonly totalInbox: number;
  readonly runningAgentCount?: number;
  readonly repoRoot?: string;
  readonly activeAgents?: readonly HandoverActiveAgentItem[];
  readonly deferredCommands?: readonly string[];
  readonly repeatedFrictions?: readonly TowerHandoverFriction[];
  readonly workerNotes?: string;
  readonly permissionAfter: PermissionMode;
  readonly permissionRestored: boolean;
}

export interface HandoverReportMissionSelection {
  readonly legacy: boolean;
  readonly created: readonly TowerMission[];
  readonly inherited: readonly TowerMission[];
  readonly createdShown: readonly TowerMission[];
  readonly inheritedShown: readonly TowerMission[];
  readonly displayed: readonly TowerMission[];
}

const MAX_GROUP_SHOWN = 20;

const EXIT_KIND_LABELS: Record<HandoverExitKind, string> = {
  'human-message': '人类发来消息（立即退出交接）',
  'agent-stop': '主控主动调用 handover.stop 收工',
  'timeout-closing': '时间预算与收官宽限耗尽（自动退出）',
  'tower-off': '退出 Tower 模式时一并退出交接',
};

const MISSION_STATUS_LABELS: Record<TowerMission['status'], string> = {
  planned: '已规划',
  active: '进行中',
  completed: '已完成待合入',
  blocked: '阻塞',
  paused: '暂停',
  merged: '已合入',
  abandoned: '已放弃',
};

const PERMISSION_MODE_NOTES: Record<PermissionMode, string> = {
  auto: 'Never Ask：自动执行与决策，拒绝 AskUserQuestion',
  yolo: 'Ask When Needed：日常编辑与命令自动执行，但风险操作和提问仍会弹窗请求人类确认',
  manual: 'Always Ask：除自动只读外均需人类逐项审批',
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

function missionIdNumber(id: string): number | undefined {
  const match = /^M(\d+)$/u.exec(id);
  return match === null ? undefined : Number.parseInt(match[1]!, 10);
}

function compareMissionId(a: TowerMission, b: TowerMission): number {
  const na = missionIdNumber(a.id);
  const nb = missionIdNumber(b.id);
  if (na !== undefined && nb !== undefined) return na - nb;
  return a.id.localeCompare(b.id);
}

function cleanExcerpt(text: string): string {
  const lines = text.replaceAll('\r\n', '\n').split('\n').map((line) => line.trimEnd());
  while (lines.length > 0 && (lines[0]!.trim() === '' || /^##\s+/.test(lines[0]!))) lines.shift();
  while (lines.length > 0 && lines.at(-1)!.trim() === '') lines.pop();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function clipPreservingLines(text: string, maxChars: number): string {
  const cleaned = cleanExcerpt(text);
  if (cleaned.length <= maxChars) return cleaned;
  const lines = cleaned.split('\n');
  const kept: string[] = [];
  let total = 0;
  for (const line of lines) {
    const sep = kept.length === 0 ? 0 : 1;
    const next = total + sep + line.length;
    if (next > maxChars - 2) {
      if (kept.length === 0 || total + sep < maxChars * 0.6) {
        const room = Math.max(1, maxChars - 2 - total - sep);
        kept.push(line.slice(0, room).trimEnd());
      }
      break;
    }
    kept.push(line);
    total = next;
  }
  return `${kept.join('\n').trimEnd()}…`;
}

function demoteHeadings(markdown: string): string {
  return markdown.replace(/^(#{1,5})\s+/gm, (_match, hashes: string) => `${hashes}# `);
}

export function extractH2Section(markdown: string, headingPrefix: string): string | undefined {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  let start = -1;
  let end = lines.length;
  let matchedTitle = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/^##\s+\S/.test(line)) continue;
    const title = line.replace(/^##\s+/, '').trim();
    if (start === -1) {
      if (title.startsWith(headingPrefix)) {
        start = i + 1;
        matchedTitle = title;
      }
      continue;
    }
    const betweenBlank = lines.slice(start, i).every((l) => l.trim() === '');
    if (title === matchedTitle && betweenBlank) {
      start = i + 1;
      continue;
    }
    end = i;
    break;
  }
  if (start === -1) return undefined;
  return cleanExcerpt(lines.slice(start, end).join('\n'));
}

function stripFullLineGuidance(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*[（(][^\n]*[）)]\s*$/u.test(line))
    .join('\n');
}

export function extractHandoverSummaryExcerpt(journalMarkdown: string): HandoverJournalExcerpt | undefined {
  const finalBody = extractH2Section(journalMarkdown, 'Final Handoff Summary');
  if (finalBody !== undefined) {
    const withoutHints = cleanExcerpt(stripFullLineGuidance(finalBody));
    const hasContent = withoutHints.split('\n').some((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
    if (hasContent) {
      return { source: 'final-summary', markdown: clipPreservingLines(withoutHints, 12_000) };
    }
  }

  const diagnosisItems = topLevelBulletItems(extractH2Section(journalMarkdown, 'Diagnosis') ?? '').slice(0, 4);
  const decisionItems = topLevelBulletItems(extractH2Section(journalMarkdown, 'Decisions') ?? '').slice(-5);

  const parts: string[] = [];
  if (diagnosisItems.length > 0) {
    parts.push(['**业务缺口诊断（Diagnosis 顶层条目原文）：**', ...diagnosisItems.map((i) => `- ${i}`)].join('\n'));
  }
  if (decisionItems.length > 0) {
    parts.push(['**方向与取舍记录（Decisions 原文）：**', ...decisionItems.map((i) => `- ${i}`)].join('\n'));
  }
  if (parts.length === 0) return undefined;
  return { source: 'journal-fallback', markdown: clipPreservingLines(parts.join('\n\n'), 5000) };
}

function topLevelBulletItems(sectionMarkdown: string): string[] {
  const items: string[] = [];
  for (const raw of sectionMarkdown.replace(/```[\s\S]*?```/gu, '').split('\n')) {
    if (/^\s/.test(raw) || /^\s*[（(][^\n]*[）)]\s*$/u.test(raw)) continue;
    const match = /^(?:\d+[.)、]|[-*])\s+(.*)$/u.exec(raw);
    if (match === null) continue;
    const text = match[1]!.trim();
    if (text.length >= 8) items.push(clipOneLine(text, 300));
  }
  return items;
}

export function parseMergeCommitsFromActivityLog(
  logText: string,
  startedAtIso: string,
  base: string,
): Map<string, string> {
  const result = new Map<string, string>();
  const startedMs = Date.parse(startedAtIso);
  for (const rawLine of logText.replaceAll('\r\n', '\n').split('\n')) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts.length < 4 || parts[1] !== TOWER_NAME || parts[2] !== 'merge') continue;
    const tsMs = Date.parse(parts[0]!);
    if (Number.isFinite(startedMs) && Number.isFinite(tsMs) && tsMs < startedMs) continue;
    const kv: Record<string, string> = {};
    for (const token of parts.slice(3)) {
      const eq = token.indexOf('=');
      if (eq === -1) continue;
      kv[token.slice(0, eq)] = token.slice(eq + 1);
    }
    if (kv['base'] !== undefined && kv['base'] !== base) continue;
    if (kv['branch'] !== undefined && kv['merge_commit'] !== undefined) {
      result.set(kv['branch'], kv['merge_commit']);
    }
  }
  return result;
}

export function selectHandoverReportMissions(
  handover: TowerHandoverState,
  missions: readonly TowerMission[],
): HandoverReportMissionSelection {
  if (handover.inheritedMissionIds === undefined) {
    const openNonPlanned = missions.filter((m) => m.status !== 'planned' && !isClosedStatus(m));
    const pool = (openNonPlanned.length > 0 ? openNonPlanned : missions.filter((m) => m.status !== 'planned')).toSorted(
      compareMissionId,
    );
    const displayed = pool.slice(0, 30);
    return {
      legacy: true,
      created: pool,
      inherited: [],
      createdShown: displayed,
      inheritedShown: [],
      displayed,
    };
  }
  const inheritedIds = new Set(handover.inheritedMissionIds);
  const preexistingIds = new Set(handover.preexistingMissionIds ?? handover.inheritedMissionIds);
  const inherited = missions
    .filter(
      (m) =>
        inheritedIds.has(m.id) &&
        (handover.preexistingMissionIds !== undefined || !isClosedStatus(m)),
    )
    .toSorted(compareMissionId);
  const created = missions.filter((m) => !preexistingIds.has(m.id)).toSorted(compareMissionId);
  const inheritedShown = inherited.slice(0, MAX_GROUP_SHOWN);
  const createdShown = created.slice(0, MAX_GROUP_SHOWN);
  const displayed = [...createdShown, ...inheritedShown];
  return {
    legacy: false,
    created,
    inherited,
    createdShown,
    inheritedShown,
    displayed,
  };
}

function toBlockquoteLines(text: string, indent: string): string[] {
  return text.split('\n').map((line) => (line.trim() === '' ? `${indent}>` : `${indent}> ${line}`));
}

function contextTitleAndSummary(context: string | undefined): { title?: string; summary?: string } {
  if (context === undefined) return {};
  const lines = context
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const first = lines[0] ?? '';
  let title: string | undefined;
  const bracket = /^【(.+)】$/u.exec(first)?.[1];
  if (bracket !== undefined) {
    const colon = bracket.lastIndexOf('：');
    const inner = (colon === -1 ? bracket : bracket.slice(colon + 1))
      .replace(/（[^）]*(?:kind:|必须|零代码|零仓库|只读)[^）]*）/gu, '')
      .replace(/[,，]?\s*charter\s*线索.*$/iu, '')
      .trim();
    if (inner.length >= 3 && /[\u4e00-\u9fff]/u.test(inner)) title = clipOneLine(inner, 60);
  } else if (/^(?:零 diff|只读|先读|完整冻结契约|契约见|这是|主 checkout|基线)/iu.test(first)) {
    const paren = /（([^（）]{8,70})）/u.exec(first)?.[1];
    const phrase = paren?.split(/[，,]/u)[0]?.replace(/[,，]?\s*charter\s*线索.*$/iu, '').trim();
    if (phrase !== undefined && phrase.length >= 6 && /[\u4e00-\u9fff]/u.test(phrase)) title = clipOneLine(phrase, 60);
  } else if (
    first.length >= 4 &&
    first.length <= 50 &&
    !/\.(?:ts|tsx|md)\b|\.tower\/|PID/u.test(first) &&
    /[\u4e00-\u9fff]/u.test(first)
  ) {
    title = clipOneLine(first.replace(/^Bet\s*\d+\s*[·・-]\s*/iu, ''), 60);
  }

  let summary: string | undefined;
  for (const line of lines.slice(1)) {
    if (/^【[^】]*】$/.test(line) || /\.(?:ts|tsx|js|md)\b|Schema|字段|函数|测试|断言|worktree/iu.test(line)) continue;
    for (const piece of line.split(/[。；]/u)) {
      const s = piece.trim().replace(/^[-*]\s*/, '');
      const cjk = (s.match(/[\u4e00-\u9fff]/gu) ?? []).length;
      if (s.length < 16 || s.length > 160 || cjk < 12 || cjk / s.length < 0.5) continue;
      if ((s.match(/`/g) ?? []).length > 2 || /[A-Za-z_]\w*\(/u.test(s)) continue;
      summary = s;
      break;
    }
    if (summary !== undefined) break;
  }
  return {
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
  };
}

function journalContractLabels(journalMarkdown: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (journalMarkdown === undefined) return result;
  const section = extractH2Section(journalMarkdown, 'Acceptance Contracts') ?? '';
  for (const line of section.split('\n')) {
    const heading = /^###\s+(.+)$/u.exec(line)?.[1];
    if (heading === undefined) continue;
    const idMatch = /\bM\d+\b/u.exec(heading);
    if (idMatch === null || result.has(idMatch[0])) continue;
    const after = heading.slice(idMatch.index + idMatch[0].length).replace(/^[\s*—–:：·-]+/u, '').trim();
    if (after.length >= 4 && /[\u4e00-\u9fff]/u.test(after)) result.set(idMatch[0], clipOneLine(after, 200));
  }
  return result;
}

function extractH3Section(markdown: string, headingPrefix: string): string | undefined {
  const lines = markdown.split('\n');
  const startIdx = lines.findIndex(
    (l) => /^###\s+\S/.test(l) && l.replace(/^###\s+/, '').trim().startsWith(headingPrefix),
  );
  if (startIdx === -1) return undefined;
  let end = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^#{2,3}\s+\S/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(startIdx + 1, end).join('\n');
}

function journalSummaryNames(journalMarkdown: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (journalMarkdown === undefined) return result;
  const chainSection =
    extractH3Section(extractH2Section(journalMarkdown, 'Final Handoff Summary') ?? '', '合入提交链') ?? '';
  const lines = chainSection.split('\n').filter((line) => /^\s*(?:\d+[.)、]|[-*])\s/.test(line));
  for (const boldOnly of [true, false]) {
    for (const line of lines) {
      const idMatch = boldOnly ? /\*\*(M\d+)\*\*/u.exec(line) : /\bM\d+\b/u.exec(line);
      if (idMatch === null || result.has(idMatch[1] ?? idMatch[0])) continue;
      const id = idMatch[1] ?? idMatch[0];
      const after = line
        .slice(idMatch.index + idMatch[0].length)
        .replace(/^[*`\s—–:：-]+/u, '')
        .split(/[（(。—]/u)[0]
        ?.trim();
      if (after !== undefined && after.length >= 3 && !after.startsWith('契约') && /[\u4e00-\u9fff]/u.test(after)) {
        result.set(id, clipOneLine(after, 80));
      }
    }
  }
  return result;
}

function missionDisplayTitle(
  mission: TowerMission,
  contractLabels: ReadonlyMap<string, string>,
  summaryNames: ReadonlyMap<string, string>,
): { title: string; businessDesc?: string } {
  const ctxInfo = contextTitleAndSummary(mission.context);
  const contractLabel = contractLabels.get(mission.id);
  const summaryName = summaryNames.get(mission.id);
  const fallbackMissionTitle = clipOneLine(mission.title.replace(new RegExp(`\\s*${mission.id}$`), ''), 80);
  if (summaryName !== undefined) {
    return { title: summaryName, businessDesc: contractLabel ?? ctxInfo.summary };
  }
  if (contractLabel !== undefined) {
    return { title: clipOneLine(contractLabel.split(/[，,。]/u)[0]!, 60), businessDesc: contractLabel };
  }
  return { title: ctxInfo.title ?? fallbackMissionTitle, businessDesc: ctxInfo.summary };
}

function reviewVerdictPart(mission: TowerMission, data: HandoverReportData): string {
  const review = data.latestReviewByBranch.get(mission.branch);
  if (mission.kind === 'survey') return 'survey 无需代码评审';
  if (review === undefined) return '独立 review 尚无记录';
  return `独立 review \`${review.status} / ${review.merge}\`（\`${review.reviewer}\` @ \`${shortSha(review.reviewedCommit)}\`）`;
}

function renderMissionBlock(
  mission: TowerMission,
  data: HandoverReportData,
  contractLabels: ReadonlyMap<string, string>,
  summaryNames: ReadonlyMap<string, string>,
): string[] {
  const statusLabel = MISSION_STATUS_LABELS[mission.status];
  const { title: headingTitle, businessDesc } = missionDisplayTitle(mission, contractLabels, summaryNames);
  const lines = [`#### \`${mission.id}\` ${headingTitle}（${statusLabel}）`, ''];
  if (businessDesc !== undefined && businessDesc !== headingTitle) {
    lines.push(`- 业务目标：${businessDesc}`);
  }

  const activeTasks = mission.tasks.filter((task) => task.dropped !== true);
  const doneTasks = activeTasks.filter((task) => task.done).length;
  const droppedCount = mission.tasks.filter((task) => task.dropped === true).length;
  const mergeCommit = data.mergeCommitByBranch?.get(mission.branch);
  const commitPart =
    mergeCommit !== undefined
      ? ` · merge commit \`${mergeCommit}\``
      : mission.completionTip !== undefined
        ? ` · 完成提交 \`${shortSha(mission.completionTip)}\``
        : '';
  const reviewPart = reviewVerdictPart(mission, data);

  lines.push(
    `- 核验状态：验收任务 ${String(doneTasks)}/${String(activeTasks.length)} 完成${droppedCount > 0 ? `（${String(droppedCount)} 项已放弃）` : ''} · 分支 \`${mission.branch}\`${commitPart} · ${reviewPart}`,
  );
  if (mission.blockers.length > 0) {
    lines.push(`- 未解阻塞：${mission.blockers.slice(0, 2).map((b) => clipOneLine(b, 140)).join('；')}`);
  }
  lines.push('');
  return lines;
}

export function renderHandoverReportMarkdown(data: HandoverReportData): string {
  const startedMs = Date.parse(data.handover.startedAt);
  const durationMin = Number.isFinite(startedMs)
    ? Math.max(0, Math.round((data.generatedAtMs - startedMs) / 60_000))
    : 0;
  const hoursText = `${Math.floor(durationMin / 60)}h ${String(durationMin % 60)}m`;

  const selection = selectHandoverReportMissions(data.handover, data.missions);
  const counts = new Map<string, number>();
  for (const mission of selection.displayed) {
    const label = MISSION_STATUS_LABELS[mission.status];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const countLine =
    [...counts.entries()].map(([label, count]) => `${label} ${String(count)}`).join(' · ') || '（本次无相关 mission）';

  const commitLines =
    data.baseCommits.length === 0
      ? ['- 交接期间 base 分支没有新增提交。']
      : [
          data.baseNonMergeCommitTotal !== undefined
            ? `- base 分支共新增 **${String(data.baseCommitTotal)}** 个提交（非 merge 提交 **${String(data.baseNonMergeCommitTotal)}** 个；列出前 ${String(data.baseCommits.length)} 条非 merge 提交）：`
            : `- base 分支共新增 **${String(data.baseCommitTotal)}** 个提交（列出前 ${String(data.baseCommits.length)} 条）：`,
          ...data.baseCommits.map((line) => {
            const tab = line.indexOf('\t');
            return tab === -1 ? `  - \`${line}\`` : `  - \`${line.slice(0, tab)}\` ${line.slice(tab + 1)}`;
          }),
        ];

  const verifyCommands = data.handover.verifyCommands ?? [];
  const verifyLines =
    verifyCommands.length === 0
      ? ['  - （charter 未声明固定 verifyCommands）']
      : verifyCommands.map((command) => `  - \`${command}\``);
  const forbidden = data.handover.forbiddenScopes ?? [];
  const forbiddenText =
    forbidden.length === 0 ? '（无额外路径红线）' : forbidden.map((g) => `\`${g}\``).join('、');

  const runningText =
    data.activeAgents !== undefined
      ? `${String(data.activeAgents.length)} 个`
      : data.runningAgentCount === undefined
        ? '见普通 Tower roster'
        : `${String(data.runningAgentCount)} 个`;

  const contractLabels = journalContractLabels(data.journalMarkdown);
  const summaryNames = journalSummaryNames(data.journalMarkdown);
  const shownExcerpt = data.journalExcerpt?.markdown ?? '';
  const diagnosisItems = data.journalMarkdown === undefined
    ? []
    : topLevelBulletItems(extractH2Section(data.journalMarkdown, 'Diagnosis') ?? '')
      .filter((item) => !shownExcerpt.includes(item.slice(0, 40)))
      .slice(0, 5);
  const decisionItems = data.journalMarkdown === undefined
    ? []
    : topLevelBulletItems(extractH2Section(data.journalMarkdown, 'Decisions') ?? '')
      .filter((item) => !shownExcerpt.includes(item.slice(0, 40)))
      .slice(-5);

  const lines: string[] = [
    HANDOVER_REPORT_MARKER,
    '## 交接班报告（代码生成 · 业务语义版）',
    '',
    '> 退出时零模型调用：本文件为完整报告。报告摘录主控手记中业务文体段落与各任务契约级业务目标，并附代码核验的 Git/review 事实；字段名、Schema、文件 diff 清单与测试断言不复制进正文（原始文件索引见 §9）。建议先看 §1/§6/§7 理解业务结果、未完成项与验证边界，再看 §3–§5 各任务明细。',
    '',
    `- 退出原因：${EXIT_KIND_LABELS[data.exitKind]}`,
    `- 时段：${data.handover.startedAt} → ${new Date(data.generatedAtMs).toISOString()}（约 ${hoursText}，原定截止 ${data.handover.deadlineAt}）`,
    `- 权限模式：${data.permissionRestored ? `已恢复为 \`${data.permissionAfter}\`` : `当前为 \`${data.permissionAfter}\`（原模式 \`${data.handover.permissionModeBefore}\`）`}（${PERMISSION_MODE_NOTES[data.permissionAfter]}）；普通 Tower 保持开启（交接已退出，后续普通 Tower 信箱唤醒仍会继续跑${data.permissionAfter === 'auto' ? '' : '，非 Never Ask 权限下可能弹出审批或提问框'}）`,
    `- 本次相关任务状态：${countLine}${selection.legacy ? '（未记录接班快照，列出当前未完结/近期任务）' : `（交接新建 ${String(selection.created.length)} 个 + 接班时未完结 ${String(selection.inherited.length)} 个；统计覆盖所列任务）`}`,
    '',
    '### 1. 交接成果速览',
    '',
  ];

  if (data.journalExcerpt?.source === 'final-summary') {
    lines.push(
      '> 来源：`.tower/HANDOVER.md` 的 `Final Handoff Summary` 原文摘录（主控手记，非代码现写；请对照 §3/§4 核验状态与 §5 Git 数据复核；子标题层级为排版已下移一级）。',
      '',
      demoteHeadings(data.journalExcerpt.markdown),
      '',
    );
  } else if (data.journalExcerpt?.source === 'journal-fallback') {
    lines.push(
      '主控未写入完整的 `Final Handoff Summary`（可能在收尾前被消息打断退出）。以下摘录 `.tower/HANDOVER.md` 中 `Diagnosis` 与 `Decisions` 顶层业务条目原文（主控手记，非代码现写）：',
      '',
      data.journalExcerpt.markdown,
      '',
    );
  } else {
    lines.push(
      '- 未找到可摘录的 `.tower/HANDOVER.md` 总结或业务条目；请直接阅读下方各任务的业务目标与核验状态。',
      '',
    );
  }

  lines.push('### 2. 业务缺口与方向取舍（主控手记原文）', '');
  if (diagnosisItems.length === 0 && decisionItems.length === 0) {
    lines.push('- 主控手记未记录额外的 `Diagnosis` / `Decisions` 业务条目（或已在 §1 摘录）。', '');
  } else {
    if (diagnosisItems.length > 0) {
      lines.push('**业务缺口诊断（Diagnosis 顶层条目）：**', ...diagnosisItems.map((i) => `- ${i}`), '');
    }
    if (decisionItems.length > 0) {
      lines.push('**方向与取舍记录（Decisions 顶层条目）：**', ...decisionItems.map((i) => `- ${i}`), '');
    }
  }

  if (selection.legacy) {
    lines.push('### 3. Mission 业务目标清单（未记录接班快照）', '');
    if (selection.createdShown.length === 0) {
      lines.push('- （无相关 mission 记录）', '');
    } else {
      for (const mission of selection.createdShown) {
        lines.push(...renderMissionBlock(mission, data, contractLabels, summaryNames));
      }
    }
    lines.push('### 4. 接班时未完结的遗留 mission', '', '- 未记录接班时未完结任务快照（见上方任务列表）。', '');
  } else {
    lines.push(
      `### 3. 交接期间新建的 mission（共 ${String(selection.created.length)} 个${selection.created.length > MAX_GROUP_SHOWN ? `，按编号列出前 ${String(MAX_GROUP_SHOWN)} 个` : ''}）`,
      '',
    );
    if (selection.createdShown.length === 0) {
      lines.push('- 交接期间没有新建 mission。', '');
    } else {
      for (const mission of selection.createdShown) {
        lines.push(...renderMissionBlock(mission, data, contractLabels, summaryNames));
      }
    }

    lines.push(
      `### 4. 接班时未完结的遗留 mission（共 ${String(selection.inherited.length)} 个${selection.inherited.length > MAX_GROUP_SHOWN ? `，按编号列出前 ${String(MAX_GROUP_SHOWN)} 个` : ''}）`,
      '',
    );
    if (selection.inheritedShown.length === 0) {
      lines.push('- 接班时板上没有未完结任务（交接前已合入/放弃的历史 mission 不在此列出）。', '');
    } else {
      for (const mission of selection.inheritedShown) {
        lines.push(...renderMissionBlock(mission, data, contractLabels, summaryNames));
      }
    }
  }

  const relevant = relevantHandoverMissions(selection);
  const openRelevant = relevant.filter((mission) => !isClosedStatus(mission));
  const deferredCommands = data.deferredCommands ?? [];
  const repeatedFrictions = data.repeatedFrictions ?? [];
  const buildMissions = relevant.filter((mission) => mission.kind === 'build');
  const uncoveredBuilds = buildMissions.filter((mission) => {
    const review = data.latestReviewByBranch.get(mission.branch);
    if (review === undefined) return true;
    return !(review.status === 'clean' || (review.status.startsWith('p2-') && review.merge === 'merge'));
  });
  const deferredNote = data.handover.allowExternalSideEffects === true
    ? '本次契约 `allowExternalSideEffects: true`（人类明确授权放行外部副作用），handover 远端副作用拦截未启用。'
    : '交接期间 `git push`（非 `--dry-run`）、`gh` 写子命令 / 写参数 `gh api`、`npm|pnpm|yarn publish` 由代码拦截并自动记入下方待批清单；本地 commit 与本地合入 base 不受影响。';
  const frictionLines =
    repeatedFrictions.length === 0
      ? ['- 未出现同一分支 tip + 同一原因反复撞 merge gate（≥3 次）的情况。']
      : repeatedFrictions.map(
          (friction) =>
            `- merge 被拒 **${String(friction.count)}** 次（分支 tip \`${shortSha(friction.tip)}\`）：${clipOneLine(friction.detail, 180)}`,
        );
  const activeAgentLines =
    data.activeAgents === undefined
      ? []
      : data.activeAgents.length === 0
        ? ['- 结束时没有正在运行中的 worker/reviewer 任务句柄（空闲待命或已结束的不在此列）。']
        : data.activeAgents.slice(0, 30).map((agent) => {
            const missionPart = agent.missionId === undefined ? '' : ` · ${agent.missionId}`;
            const branchPart = agent.branch === undefined ? '' : ` · 分支 \`${agent.branch}\``;
            const wtPart = agent.worktreePath === undefined ? '' : ` · worktree \`${agent.worktreePath}\``;
            return `- \`${agent.name}\`（${agent.kind}${missionPart}）${branchPart}${wtPart}`;
          });
  const workerNotesBody = cleanExcerpt(
    (data.workerNotes ?? '')
      .split('\n')
      .filter((line) => !line.startsWith('# ') && !line.startsWith('Field evidence from workers'))
      .join('\n'),
  );
  const workerNotesExcerpt =
    workerNotesBody.length <= 4_000
      ? workerNotesBody
      : `…（篇幅较长，仅摘录末尾 4,000 字符；全文见 \`.tower/HANDOVER-NOTES.md\`）\n${workerNotesBody.slice(-4_000)}`;
  const deferredDirectionBody = summarySubsectionExcerpt(data.journalMarkdown, '变更/暂缓的方向与理由');
  const remainingRiskBody = summarySubsectionExcerpt(data.journalMarkdown, '遗留风险与建议下一步');
  const ranChecksBody = summarySubsectionExcerpt(data.journalMarkdown, '实际运行的验证');

  lines.push(
    `### 5. Git 实测合入结果（${data.base} 分支）`,
    '',
    `- base 分支 HEAD：\`${shortSha(data.baseTipAfter)}\`（交接开始时 \`${shortSha(data.handover.baseTipAtStart)}\`）`,
    ...commitLines,
    '',
    '### 6. 未完成 / 搁置项（Not done · 代码实测）',
    '',
  );
  if (openRelevant.length === 0) {
    lines.push('- 本次相关任务均已合入或放弃，没有未完结 mission。', '');
  } else {
    for (const mission of openRelevant.slice(0, 40)) {
      const activeTasks = mission.tasks.filter((task) => task.dropped !== true);
      const doneTasks = activeTasks.filter((task) => task.done).length;
      const { title } = missionDisplayTitle(mission, contractLabels, summaryNames);
      const blockerPart =
        mission.blockers.length === 0
          ? ''
          : ` · 未解阻塞：${mission.blockers.slice(0, 2).map((b) => clipOneLine(b, 120)).join('；')}`;
      lines.push(
        `- \`${mission.id}\` ${title}（${MISSION_STATUS_LABELS[mission.status]}）— 验收任务 ${String(doneTasks)}/${String(activeTasks.length)} 完成 · 分支 \`${mission.branch}\` · ${reviewVerdictPart(mission, data)}${blockerPart}`,
      );
    }
    if (openRelevant.length > 40) {
      lines.push(`- …另有 ${String(openRelevant.length - 40)} 个未完结 mission 见 §3/§4 与 \`.tower/comms/missions/\`。`);
    }
    lines.push('');
  }
  if (deferredDirectionBody.length > 0) {
    lines.push('**方向变更 / 暂缓说明（主控手记原文）：**', '', ...toBlockquoteLines(deferredDirectionBody, ''), '');
  }
  if (remainingRiskBody.length > 0) {
    lines.push('**遗留风险与建议下一步（主控手记原文）：**', '', ...toBlockquoteLines(remainingRiskBody, ''), '');
  }

  lines.push(
    '### 7. 验证证据边界与未验证声明',
    '',
    '- 本报告在退出时纯代码生成，**未代为执行任何验证命令**。「已合入」只代表合并当下通过了 tower merge gate（review 结论、`forbiddenScopes` 路径检查等），不代表退出当下重新跑过测试。',
    `- charter \`verifyCommands\` 共声明 ${String(verifyCommands.length)} 条（完整清单见 §10）：**声明清单本身不构成已执行证明**；未在下文或会话工具记录中实际跑过的项，一律视为未验证。`,
    `- build 分支独立评审结论覆盖：${String(buildMissions.length - uncoveredBuilds.length)}/${String(buildMissions.length)} 个有通过结论（clean 或 handover 允许的 p2 merge）的独立 review 记录${
      uncoveredBuilds.length === 0
        ? ''
        : `；未达此覆盖的 mission：${uncoveredBuilds.slice(0, 10).map((m) => m.id).join('、')}${uncoveredBuilds.length > 10 ? ` 等 ${String(uncoveredBuilds.length)} 个` : ''}`
    }。`,
    '',
  );
  if (ranChecksBody.length > 0) {
    lines.push(
      '**主控手记「实际运行的验证」自述原文（代码未复核其真实性）：**',
      '',
      ...toBlockquoteLines(ranChecksBody, ''),
      '',
    );
  } else {
    lines.push('- 主控未填写「实际运行的验证」小节：除 merge gate 核验记录外，其余验证均视为未确认执行。', '');
  }

  lines.push('### 8. 待人批准的远端操作与反复撞墙信号', '', deferredNote, '');
  if (deferredCommands.length === 0) {
    lines.push('- 待批清单为空：没有记录到被拦截的远端副作用命令（或未启用拦截）。', '');
  } else {
    lines.push('**被拦截、待你批准后手动执行（或吩咐主控执行）的命令：**', '');
    for (const command of deferredCommands) lines.push(`- \`${command}\``);
    lines.push('');
  }
  lines.push('**反复撞墙信号（同一分支 tip + 同一 merge gate 原因被拒 ≥3 次，代码计数）**：', '', ...frictionLines, '');

  lines.push(
    '### 9. 仍在运行的现场与接管方式',
    '',
    `- 主 checkout 目录：\`${data.repoRoot ?? '(unknown)'}\` · base 分支 \`${data.base}\`（当前 HEAD \`${shortSha(data.baseTipAfter)}\`）`,
    `- 结束时仍在运行的 agent：${runningText}（普通 Tower 保留在途 worker，不强制杀死）；inbox 未读 ${String(data.unreadInbox)} / ${String(data.totalInbox)}`,
    ...activeAgentLines,
    '- 接管方式：直接在当前会话发消息说明要接管或调整哪项工作即可（普通 Tower 继续调度，信箱唤醒仍有效）；也可让主控用 `tower.status()` / `tower.worker.transcript` 查看上述 agent 的最新进展，或到上方列出的 worktree 目录检查未提交改动。',
    '',
  );
  if (workerNotesExcerpt.length > 0) {
    lines.push(
      '**一线 worker/reviewer 现场笔记摘录（`.tower/HANDOVER-NOTES.md`，worker 自述证据，供参考）：**',
      '',
      ...toBlockquoteLines(workerNotesExcerpt, ''),
      '',
    );
  } else {
    lines.push('- 本轮暂无 worker/reviewer 写入的现场笔记（`.tower/HANDOVER-NOTES.md`）。', '');
  }
  lines.push(
    '- 原始记录索引：主控手记 `.tower/HANDOVER.md`；worker 现场笔记 `.tower/HANDOVER-NOTES.md`；待批远端命令 `.tower/HANDOVER-DEFERRED.md`；任务验收字段 `.tower/comms/missions/`；worker 交付报告全文 `.tower/comms/inbox/`（action 为 complete）；独立评审全文 `.tower/comms/reviews/`。',
    '',
    '### 10. Charter 红线与契约原文',
    '',
    `- 交付级预期：${handoverDeliveryLevelLabel(handoverDeliveryLevel(data.handover))}（${handoverDeliveryLevelShortRule(handoverDeliveryLevel(data.handover))}）`,
    `- 禁改路径红线（merge gate 强制）：${forbiddenText}`,
    '- 声明的基线验证命令（charter `verifyCommands`）：',
    ...verifyLines,
    '',
    '愿景（charter 原文）：',
    '',
    ...toBlockquoteLines(data.handover.vision, ''),
    '',
  );

  return lines.join('\n');
}

function relevantHandoverMissions(selection: HandoverReportMissionSelection): readonly TowerMission[] {
  if (selection.legacy) return selection.created;
  const seen = new Set<string>();
  const result: TowerMission[] = [];
  for (const mission of [...selection.created, ...selection.inherited]) {
    if (seen.has(mission.id)) continue;
    seen.add(mission.id);
    result.push(mission);
  }
  return result;
}

function summarySubsectionExcerpt(journalMarkdown: string | undefined, headingPrefix: string): string {
  if (journalMarkdown === undefined) return '';
  const summary = extractH2Section(journalMarkdown, 'Final Handoff Summary') ?? '';
  return cleanExcerpt(stripFullLineGuidance(extractH3Section(summary, headingPrefix) ?? ''));
}

function handoverConclusionLine(journalMarkdown: string | undefined): string | undefined {
  const body = summarySubsectionExcerpt(journalMarkdown, '交付结论');
  if (body.length === 0) return undefined;
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  return lines.length === 0 ? undefined : clipOneLine(lines.slice(0, 2).join(' '), 180);
}

export function renderHandoverReportSummary(data: HandoverReportData, fullRelPath: string): string {
  const startedMs = Date.parse(data.handover.startedAt);
  const durationMin = Number.isFinite(startedMs)
    ? Math.max(0, Math.round((data.generatedAtMs - startedMs) / 60_000))
    : 0;
  const hoursText = `${Math.floor(durationMin / 60)}h ${String(durationMin % 60)}m`;
  const selection = selectHandoverReportMissions(data.handover, data.missions);
  const relevant = relevantHandoverMissions(selection);
  const statusOrder: readonly TowerMission['status'][] = [
    'merged',
    'completed',
    'active',
    'blocked',
    'paused',
    'planned',
    'abandoned',
  ];
  const statusParts = statusOrder
    .map((status) => ({
      label: MISSION_STATUS_LABELS[status],
      count: relevant.filter((mission) => mission.status === status).length,
    }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.label} ${String(entry.count)}`);
  const openMissions = relevant.filter((mission) => !isClosedStatus(mission));
  const openText =
    openMissions.length === 0
      ? '无未完结 mission'
      : `${openMissions.slice(0, 4).map((mission) => `${mission.id}(${MISSION_STATUS_LABELS[mission.status]})`).join('、')}${
          openMissions.length > 4 ? ` 等 ${String(openMissions.length)} 项` : ''
        }`;
  const agentsText =
    data.activeAgents !== undefined
      ? data.activeAgents.length === 0
        ? '结束时无正在运行的 worker/reviewer 任务句柄'
        : `仍有 ${String(data.activeAgents.length)} 个运行中的 agent（${data.activeAgents
            .slice(0, 3)
            .map((agent) => agent.name)
            .join('、')}${data.activeAgents.length > 3 ? ' 等' : ''}）`
      : `运行中 agent 见普通 Tower roster${data.runningAgentCount === undefined ? '' : `（${String(data.runningAgentCount)} 个）`}`;
  const deferredCount = (data.deferredCommands ?? []).length;
  const frictionCount = (data.repeatedFrictions ?? []).length;

  return [
    HANDOVER_REPORT_MARKER,
    '## 交接班报告（摘要）',
    '',
    `- 退出与权限：${EXIT_KIND_LABELS[data.exitKind]}；权限${data.permissionRestored ? '已恢复为' : '保持为'} \`${data.permissionAfter}\`（${PERMISSION_MODE_NOTES[data.permissionAfter]}）。`,
    `- 时段与代码：约 ${hoursText}；base \`${data.base}\` \`${shortSha(data.handover.baseTipAtStart)}\` → \`${shortSha(data.baseTipAfter)}\`（新增非 merge 提交 ${String(data.baseNonMergeCommitTotal ?? data.baseCommits.length)} 个）。`,
    `- 任务状态：${statusParts.join(' · ') || '无相关 mission'}。`,
    `- 业务结论：${handoverConclusionLine(data.journalMarkdown) ?? '主控未留下可摘录的交付结论（见完整报告各任务与手记摘录）。'}`,
    `- 未完结（Not done）：${openText}。`,
    `- 现场接管：${agentsText}；普通 Tower 保持开启，在途工作保留；inbox 未读 ${String(data.unreadInbox)}。`,
    `- 待人处理与异常信号：待批远端命令 ${String(deferredCount)} 条${data.handover.allowExternalSideEffects === true ? '（本次契约已授权外部副作用）' : ''}；同一状态反复撞 merge gate（≥3 次）${String(frictionCount)} 处。`,
    '- 验证边界：「已合入」代表通过 merge gate 与当时 review，退出时未重跑测试；verifyCommands 清单不等于已执行，未验证核对见全文 §7。',
    '',
    `**完整报告全文（各任务详情、未验证核对、待批命令与现场 worktree 路径）：\`${fullRelPath}\`**`,
    '用 Read 打开该文件查看，或吩咐主控读取后回答你的具体问题；最新一份同内容也保存在 `.tower/HANDOVER-REPORT.md`。',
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
  readonly activeAgentIds?: ReadonlySet<string>;
}

export async function emitHandoverReport(
  input: EmitHandoverReportInput,
): Promise<{ markdown: string; summary: string; savedPath?: string }> {
  const store = input.store;
  const state = await store.load().catch(() => undefined);
  const base = state?.base ?? '(unknown)';
  const baseTipAfter =
    state === undefined
      ? undefined
      : (await tryGit(store.repoRoot, ['rev-parse', base])) ?? undefined;
  let baseCommits: string[] = [];
  let baseCommitTotal = 0;
  let baseNonMergeCommitTotal: number | undefined;
  const baseTipAtStart = input.handover.baseTipAtStart;
  if (baseTipAtStart !== undefined && baseTipAfter !== undefined && baseTipAtStart !== baseTipAfter) {
    const range = `${baseTipAtStart}..${baseTipAfter}`;
    const countRaw = await tryGit(store.repoRoot, ['rev-list', '--count', range]);
    const parsedCount = Number.parseInt(countRaw ?? '', 10);
    baseCommitTotal = Number.isFinite(parsedCount) ? parsedCount : 0;
    const nonMergeCountRaw = await tryGit(store.repoRoot, ['rev-list', '--count', '--no-merges', range]);
    const parsedNonMerge = Number.parseInt(nonMergeCountRaw ?? '', 10);
    baseNonMergeCommitTotal = Number.isFinite(parsedNonMerge) ? parsedNonMerge : undefined;
    const logRaw = await tryGit(store.repoRoot, ['log', '--no-merges', '--format=%h%x09%s', '-n', '20', range]);
    baseCommits = (logRaw ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (baseCommitTotal === 0) baseCommitTotal = baseCommits.length;
    if (baseNonMergeCommitTotal === undefined) baseNonMergeCommitTotal = baseCommits.length;
  }

  const missions = state?.missions ?? [];
  const selection = selectHandoverReportMissions(input.handover, missions);
  const latestReviewByBranch = new Map<string, HandoverReportReviewSummary>();
  await Promise.all(
    selection.displayed.map(async (mission) => {
      if (mission.kind === 'survey' || mission.status === 'planned') return;
      const reviews = await store.reviewsFor(mission.branch).catch(() => []);
      const latest = reviews.at(-1);
      if (latest === undefined) return;
      latestReviewByBranch.set(mission.branch, {
        reviewer: latest.reviewer,
        status: latest.status,
        merge: latest.merge,
        reviewedCommit: latest.reviewedCommit,
      });
    }),
  );

  const journalText = await readFile(
    store.abs(join(TOWER_ROOT, HANDOVER_JOURNAL_FILE)),
    'utf8',
  ).catch(() => undefined);
  const journalExcerpt =
    journalText === undefined ? undefined : extractHandoverSummaryExcerpt(journalText);

  const activityText = await readFile(store.abs(ACTIVITY_LOG), 'utf8').catch(() => '');
  const mergeCommitByBranch = parseMergeCommitsFromActivityLog(
    activityText,
    input.handover.startedAt,
    base,
  );

  const inbox = await store.inboxCounts(TOWER_NAME).catch(() => ({ unread: 0, total: 0 }));
  const [deferredCommands, workerNotes] = await Promise.all([
    store.readHandoverDeferredCommands().catch(() => [] as readonly string[]),
    store.readHandoverNotes().catch(() => ''),
  ]);
  const activeIds = input.activeAgentIds;
  const activeAgents: HandoverActiveAgentItem[] | undefined =
    activeIds === undefined || state === undefined
      ? undefined
      : state.roster.agents
          .filter((agent) => agent.diedAt === undefined && activeIds.has(agent.agentId))
          .map((agent) => {
            const mission =
              agent.missionId === undefined
                ? undefined
                : state.missions.find((candidate) => candidate.id === agent.missionId);
            const branch = agent.branch ?? agent.reviewTarget ?? mission?.branch;
            const worktreeSlot = agent.worktree ?? (agent.kind === 'worker' ? mission?.worktree : undefined);
            return {
              name: agent.name,
              kind: agent.kind,
              ...(agent.missionId === undefined ? {} : { missionId: agent.missionId }),
              ...(branch === undefined ? {} : { branch }),
              ...(worktreeSlot === undefined
                ? {}
                : { worktreePath: store.abs(join(WORKTREES_DIR, worktreeSlot)) }),
            };
          });
  const repeatedFrictions = Object.values(state?.handoverFrictions ?? {})
    .filter((friction) => friction.count >= 3)
    .toSorted((a, b) => b.count - a.count);
  const generatedAtMs = Date.now();

  const data: HandoverReportData = {
    exitKind: input.exitKind,
    generatedAtMs,
    handover: input.handover,
    base,
    ...(baseTipAfter === undefined ? {} : { baseTipAfter }),
    baseCommits,
    baseCommitTotal,
    ...(baseNonMergeCommitTotal === undefined ? {} : { baseNonMergeCommitTotal }),
    missions,
    latestReviewByBranch,
    mergeCommitByBranch,
    ...(journalExcerpt === undefined ? {} : { journalExcerpt }),
    ...(journalText === undefined ? {} : { journalMarkdown: journalText }),
    unreadInbox: inbox.unread,
    totalInbox: inbox.total,
    ...(input.runningAgentCount === undefined ? {} : { runningAgentCount: input.runningAgentCount }),
    repoRoot: store.repoRoot,
    ...(activeAgents === undefined ? {} : { activeAgents }),
    deferredCommands,
    repeatedFrictions,
    workerNotes,
    permissionAfter: input.permissionAfter,
    permissionRestored: input.permissionRestored,
  };
  const markdown = renderHandoverReportMarkdown(data);

  const fileStem = `${new Date(generatedAtMs).toISOString().slice(0, 19).replaceAll(':', '-')}-${input.exitKind}`;
  let savedPath: string | undefined;
  try {
    const saved = await store.saveHandoverReport(markdown, fileStem);
    savedPath = saved.archiveRel;
  } catch {}
  const summary = renderHandoverReportSummary(data, savedPath ?? join(TOWER_ROOT, HANDOVER_REPORT_FILE));

  await input.dispatcher
    .dispatch(
      new WarningIssued({
        agentId: input.agentId,
        code: HANDOVER_REPORT_WARNING_CODE,
        message: summary,
      }),
    )
    .catch(() => undefined);

  return { markdown, summary, ...(savedPath === undefined ? {} : { savedPath }) };
}
