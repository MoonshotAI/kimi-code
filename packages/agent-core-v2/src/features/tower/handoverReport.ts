import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { WarningIssued } from '#/agent/profile/profileOps';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { IEventDispatcher } from '#/state/eventDispatcher';

import {
  ACTIVITY_LOG,
  TOWER_NAME,
  TOWER_ROOT,
  tryGit,
  type TowerMission,
  type TowerStore,
} from './protocol/index';
import type { TowerHandoverState } from './protocol/types';
import { HANDOVER_JOURNAL_FILE } from './handover';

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
  readonly decisionExcerpt?: string;
}

export interface HandoverJournalExcerpt {
  readonly source: 'final-summary' | 'journal-fallback';
  readonly markdown: string;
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
  readonly completionReportByMission?: ReadonlyMap<string, string>;
  readonly mergeCommitByBranch?: ReadonlyMap<string, string>;
  readonly journalExcerpt?: HandoverJournalExcerpt;
  readonly unreadInbox: number;
  readonly totalInbox: number;
  readonly runningAgentCount?: number;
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

const WORKER_SUMMARY_HEADINGS = ['交付结论', '结论', '交付结果', '实测结论', 'Summary', 'summary'];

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

function isFileListLine(line: string): boolean {
  const trimmed = line.trim();
  if (/^(?:改动文件|提交文件|变更文件|文件清单)(?:\s*[（(][^）)]*[）)])?\s*[:：]?\s*$/u.test(trimmed)) return true;
  return /^[-*]\s+[\w@./{}*[\]-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|toml|ya?ml|sql)(?:\s|[（(]|$)/u.test(trimmed);
}

function stripInlineFileList(line: string): string {
  return line
    .replace(/(?:改动文件|提交文件|变更文件|文件清单)(?:\s*[（(][^）)\n]*[）)])?\s*[:：].*$/u, '')
    .trimEnd();
}

function isRedFirstLine(line: string): boolean {
  return /^\s*(?:\d+[.)、]\s*)?\[?\s*RED[- ]?FIRST/iu.test(line);
}

function extractNumberedBusinessItems(text: string, maxItems = 2, itemMaxChars = 180): string[] {
  return text
    .split('\n')
    .filter((line) => /^\s*\d+[.)、]\s+\S/.test(line) && !isRedFirstLine(line))
    .slice(0, maxItems)
    .map((line) => clipOneLine(line, itemMaxChars));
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

  const decisions = extractH2Section(journalMarkdown, 'Decisions');
  const decisionBullets = (decisions ?? '')
    .split('\n')
    .filter((line) => /^-\s+\S/.test(line) && !/^\s*[（(]/.test(line))
    .slice(-6)
    .map((line) => clipOneLine(line, 260));

  const draft = extractH2Section(journalMarkdown, 'Handoff Draft');
  let draftExcerpt = '';
  if (draft !== undefined) {
    const h3Indices = draft
      .split('\n')
      .map((line, index) => (/^###\s+\S/.test(line) ? index : -1))
      .filter((index) => index !== -1);
    const draftLines = draft.split('\n');
    if (h3Indices.length > 0) {
      const from = h3Indices[Math.max(0, h3Indices.length - 2)]!;
      draftExcerpt = cleanExcerpt(
        draftLines
          .slice(from)
          .map((line) => (line.startsWith('### ') ? `**${line.slice(4).trim()}**` : line))
          .join('\n'),
      );
    } else {
      draftExcerpt = clipPreservingLines(
        draft
          .split('\n')
          .filter((line) => line.trim() !== '' && !/^\s*[（(][^\n]*[）)]\s*$/u.test(line))
          .slice(0, 10)
          .join('\n'),
        2000,
      );
    }
  }

  const parts: string[] = [];
  if (decisionBullets.length > 0) parts.push(['**Decisions 最近记录（原文）：**', ...decisionBullets].join('\n'));
  if (draftExcerpt.length > 0) parts.push(`**Handoff Draft 最近记录（原文）：**\n\n${draftExcerpt}`);
  if (parts.length === 0) return undefined;
  return { source: 'journal-fallback', markdown: clipPreservingLines(parts.join('\n\n'), 5000) };
}

export function extractWorkerReportSummary(reportBody: string, maxChars = 420): string {
  const normalized = reportBody.replaceAll('\r\n', '\n');
  for (const heading of WORKER_SUMMARY_HEADINGS) {
    const section = extractH2Section(normalized, heading);
    if (section !== undefined && section.trim().length > 0) {
      return clipPreservingLines(
        section
          .split('\n')
          .filter((line) => !isFileListLine(line))
          .join('\n'),
        maxChars,
      );
    }
  }

  const introRaw = normalized.split(/^##\s+/m)[0] ?? '';
  const intro = cleanExcerpt(
    introRaw
      .split('\n')
      .filter(
        (line) =>
          !/^#\s+/.test(line) &&
          !isFileListLine(line) &&
          !isRedFirstLine(line) &&
          !/^\s*提交\s*[:：].*分支/.test(line),
      )
      .map(stripInlineFileList)
      .join('\n'),
  );
  if (intro.length > 0 && (intro.length >= 80 || intro.includes('结论') || intro.includes('Summary'))) {
    return clipPreservingLines(intro, maxChars);
  }
  const numbered = extractNumberedBusinessItems(normalized);
  if (numbered.length > 0) {
    return clipPreservingLines(intro.length > 0 ? `${intro}\n${numbered.join('\n')}` : numbered.join('\n'), maxChars);
  }
  if (intro.length > 0) return clipPreservingLines(intro, maxChars);

  const firstContent = normalized
    .split(/^##\s+/m)
    .slice(1)
    .find((chunk) => {
      const title = chunk.split('\n', 1)[0] ?? '';
      return !/改动文件|提交文件|变更文件|Files Changed/i.test(title);
    });
  if (firstContent !== undefined) {
    const body = firstContent
      .split('\n')
      .slice(1)
      .filter((line) => !isFileListLine(line))
      .join('\n');
    const cleaned = cleanExcerpt(body);
    if (cleaned.length > 0) return clipPreservingLines(cleaned, maxChars);
  }
  return clipPreservingLines(cleanExcerpt(normalized), maxChars);
}

export function extractReviewDecisionSummary(reviewMarkdown: string, maxChars = 650): string | undefined {
  const section = extractH2Section(reviewMarkdown, 'Decision');
  if (section === undefined || section.trim() === '') return undefined;
  return clipPreservingLines(section, maxChars);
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

function firstContextLine(context: string | undefined): string | undefined {
  if (context === undefined) return undefined;
  const line = context
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (line === undefined) return undefined;
  return clipOneLine(line.replace(/^【(.+)】$/u, '$1'), 140);
}

function renderMissionBlock(mission: TowerMission, data: HandoverReportData): string[] {
  const statusLabel = MISSION_STATUS_LABELS[mission.status];
  const contextLine = firstContextLine(mission.context);
  const headingTitle = contextLine ?? clipOneLine(mission.title, 100);
  const lines = [`#### \`${mission.id}\` ${headingTitle}（${statusLabel}）`, ''];

  const activeTasks = mission.tasks.filter((task) => task.dropped !== true);
  const doneTasks = activeTasks.filter((task) => task.done).length;
  const mergeCommit = data.mergeCommitByBranch?.get(mission.branch);
  const commitBits = [
    `\`${mission.branch}\``,
    ...(mergeCommit !== undefined
      ? [`merge commit \`${mergeCommit}\``]
      : mission.completionTip !== undefined
        ? [`完成提交 \`${shortSha(mission.completionTip)}\``]
        : []),
  ];
  lines.push(`- 分支与提交：${commitBits.join(' · ')}`);
  if (contextLine !== undefined) {
    lines.push(`- 内部标题：${clipOneLine(mission.title, 120)}`);
  }

  const nonRedTasks = activeTasks.filter((task) => !isRedFirstLine(task.text));
  const taskPool = nonRedTasks.length > 0 ? nonRedTasks : activeTasks;
  const shownTasks = taskPool.slice(0, 4);
  const droppedCount = mission.tasks.filter((task) => task.dropped === true).length;
  lines.push(
    `- 任务进度：${String(doneTasks)}/${String(activeTasks.length)} 完成${droppedCount > 0 ? `（另有 ${String(droppedCount)} 项已放弃）` : ''}；任务原文摘录：`,
  );
  for (const task of shownTasks) {
    const tag = task.acceptance === true ? '[验收] ' : '';
    lines.push(`  - [${task.done ? 'x' : ' '}] ${tag}${clipOneLine(task.text, 160)}`);
  }
  if (taskPool.length > shownTasks.length) {
    lines.push(`  - （其余 ${String(taskPool.length - shownTasks.length)} 项略，完整任务清单见 mission 文件）`);
  }

  const workerReport = data.completionReportByMission?.get(mission.id);
  const workerSummary = workerReport === undefined ? '' : extractWorkerReportSummary(workerReport, 480);
  if (workerSummary.length > 0) {
    lines.push('- worker 交付报告摘录（原文）：', ...toBlockquoteLines(workerSummary, '  '));
  } else {
    const lastNote = mission.notes.at(-1);
    const reportState = mission.status === 'merged' ? '未找到 inbox 完成报告原文' : '尚无 worker 完成报告';
    lines.push(`- ${reportState}${lastNote === undefined ? '' : `；最近备注：${clipOneLine(lastNote, 160)}`}`);
  }

  if (mission.kind === 'survey') {
    lines.push('- 独立 review：survey 任务按协议无需代码评审');
  } else {
    const review = data.latestReviewByBranch.get(mission.branch);
    if (review === undefined) {
      lines.push('- 独立 review：尚无评审记录');
    } else {
      lines.push(
        `- 独立 review：\`${review.status} / ${review.merge}\` · reviewer \`${review.reviewer}\` · 评审提交 \`${shortSha(review.reviewedCommit)}\``,
      );
      if (review.decisionExcerpt !== undefined && review.decisionExcerpt.length > 0) {
        lines.push('  - reviewer `Decision` 原文摘录：', ...toBlockquoteLines(review.decisionExcerpt, '    '));
      }
    }
  }

  if (mission.blockers.length > 0) {
    lines.push(`- 当前阻塞：${mission.blockers.slice(0, 2).map((b) => clipOneLine(b, 160)).join('；')}`);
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
    data.runningAgentCount === undefined ? '见普通 Tower roster' : `${String(data.runningAgentCount)} 个`;

  const lines: string[] = [
    HANDOVER_REPORT_MARKER,
    '## 交接班报告（代码生成 · 附原文摘录）',
    '',
    '> 代码负责核验 Git/协议数据并从已落盘文本中原样摘录（各段标注来源），不代替模型撰写业务总结。建议先看 §1 业务速览，再按 §2/§3 逐任务核对交付与独立评审，最后对照 §4 Git 提交硬证据。',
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
      '> 来源：`.tower/HANDOVER.md` 的 `Final Handoff Summary` 原文摘录（主控手记，非代码现写；请对照 §2/§3 独立评审与 §4 Git 数据复核；子标题层级为排版已下移一级）。',
      '',
      demoteHeadings(data.journalExcerpt.markdown),
      '',
    );
  } else if (data.journalExcerpt?.source === 'journal-fallback') {
    lines.push(
      '主控未写入完整的 `Final Handoff Summary`（可能在收尾前被消息打断退出）。以下摘录 `.tower/HANDOVER.md` 中 `Decisions` 与最近 `Handoff Draft` 原文供参考（主控手记，非代码现写）：',
      '',
      ...toBlockquoteLines(data.journalExcerpt.markdown, ''),
      '',
    );
  } else {
    lines.push(
      '- 未找到可摘录的 `.tower/HANDOVER.md` 总结内容；请直接阅读下方逐任务的验收项、worker 交付报告摘录与独立 review 结论摘录。',
      '',
    );
  }

  if (selection.legacy) {
    lines.push('### 2. Mission 业务明细（未记录接班快照）', '');
    if (selection.createdShown.length === 0) {
      lines.push('- （无相关 mission 记录）', '');
    } else {
      for (const mission of selection.createdShown) {
        lines.push(...renderMissionBlock(mission, data));
      }
    }
  } else {
    lines.push(
      `### 2. 交接期间新建的 mission（共 ${String(selection.created.length)} 个${selection.created.length > MAX_GROUP_SHOWN ? `，按编号列出前 ${String(MAX_GROUP_SHOWN)} 个` : ''}）`,
      '',
    );
    if (selection.createdShown.length === 0) {
      lines.push('- 交接期间没有新建 mission。', '');
    } else {
      for (const mission of selection.createdShown) {
        lines.push(...renderMissionBlock(mission, data));
      }
    }

    lines.push(
      `### 3. 接班时未完结的遗留 mission（共 ${String(selection.inherited.length)} 个${selection.inherited.length > MAX_GROUP_SHOWN ? `，按编号列出前 ${String(MAX_GROUP_SHOWN)} 个` : ''}）`,
      '',
    );
    if (selection.inheritedShown.length === 0) {
      lines.push('- 接班时板上没有未完结任务（交接前已合入/放弃的历史 mission 不在此列出）。', '');
    } else {
      for (const mission of selection.inheritedShown) {
        lines.push(...renderMissionBlock(mission, data));
      }
    }
  }

  lines.push(
    `### 4. Git 实测合入结果（${data.base} 分支）`,
    '',
    `- base 分支 HEAD：\`${shortSha(data.baseTipAfter)}\`（交接开始时 \`${shortSha(data.handover.baseTipAtStart)}\`）`,
    ...commitLines,
    '',
    '### 5. Charter 红线与声明的验证命令',
    '',
    `- 禁改路径红线（merge gate 强制）：${forbiddenText}`,
    '- 声明的基线验证命令（charter `verifyCommands`）：',
    ...verifyLines,
    '- 说明：上方只列出声明过的验证命令，不代表每条都已跑过；实际执行与退出码以会话工具调用记录、§1 验证小节和各任务独立评审记录为准。',
    '',
    '愿景（charter 原文）：',
    '',
    ...toBlockquoteLines(data.handover.vision, ''),
    '',
    '### 6. 现场残余与完整记录索引',
    '',
    `- 结束时仍在运行的 agent：${runningText}（普通 Tower 保留在途 worker，不强制杀死）；inbox 未读 ${String(data.unreadInbox)} / ${String(data.totalInbox)}`,
    '- 完整主控手记：`.tower/HANDOVER.md`；mission 定义与评审原文：`.tower/comms/missions/`、`.tower/comms/reviews/`。',
    '',
  );

  return lines.join('\n');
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
      const reviewText = await readFile(store.abs(latest.file), 'utf8').catch(() => '');
      const decisionExcerpt = extractReviewDecisionSummary(reviewText);
      latestReviewByBranch.set(mission.branch, {
        reviewer: latest.reviewer,
        status: latest.status,
        merge: latest.merge,
        reviewedCommit: latest.reviewedCommit,
        ...(decisionExcerpt === undefined ? {} : { decisionExcerpt }),
      });
    }),
  );

  const completionReports = await store.completionReportsByMission().catch(() => undefined);
  const completionReportByMission =
    completionReports === undefined
      ? undefined
      : new Map([...completionReports.entries()].map(([id, entry]) => [id, entry.body]));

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

  const data: HandoverReportData = {
    exitKind: input.exitKind,
    generatedAtMs: Date.now(),
    handover: input.handover,
    base,
    ...(baseTipAfter === undefined ? {} : { baseTipAfter }),
    baseCommits,
    baseCommitTotal,
    ...(baseNonMergeCommitTotal === undefined ? {} : { baseNonMergeCommitTotal }),
    missions,
    latestReviewByBranch,
    ...(completionReportByMission === undefined ? {} : { completionReportByMission }),
    mergeCommitByBranch,
    ...(journalExcerpt === undefined ? {} : { journalExcerpt }),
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
