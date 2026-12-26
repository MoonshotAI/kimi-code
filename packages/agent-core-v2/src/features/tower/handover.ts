import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { PromptOrigin } from '#/agent/contextMemory/types';

import { TOWER_ROOT } from './protocol/paths';
import type {
  TowerDeliveryLevel,
  TowerMission,
  TowerRosterEntry,
  TowerState,
  TowerHandoverState,
} from './protocol/types';

export const TOWER_HANDOVER_ORIGIN_NAME = 'tower_handover';
export const HANDOVER_JOURNAL_FILE = 'HANDOVER.md';

export const HANDOVER_DEFAULT_HOURS = 8;
export const HANDOVER_MIN_HOURS = 0.05;
export const HANDOVER_MAX_HOURS = 72;
export const HANDOVER_CLOSING_GRACE_MS = 10 * 60_000;
export const HANDOVER_IDLE_AFTER_MS = 60_000;
export const HANDOVER_IDLE_NO_PROGRESS_LIMIT = 3;
export const HANDOVER_IDLE_BACKOFF_MS = 15 * 60_000;

export const HANDOVER_DEFAULT_DELIVERY_LEVEL: TowerDeliveryLevel = 'demo';

export function handoverDeliveryLevel(handover: Pick<TowerHandoverState, 'deliveryLevel'>): TowerDeliveryLevel {
  return handover.deliveryLevel ?? HANDOVER_DEFAULT_DELIVERY_LEVEL;
}

export function handoverDeliveryLevelLabel(level: TowerDeliveryLevel): string {
  if (level === 'poc') return 'PoC 原型级';
  if (level === 'commercial') return '商业产品级';
  return 'Demo 演示级';
}

export function handoverDeliveryLevelShortRule(level: TowerDeliveryLevel): string {
  if (level === 'poc') return '最小成本验证核心假设，允许显式标注简化，严禁冒充成品';
  if (level === 'commercial') return '正式产品细致度：覆盖异常边界与回归，宁少而完整扎实';
  return '主链路可连贯演示/试玩闭环优先，非主路径边角记已知限制';
}

export function handoverDeliveryLevelGuidance(level: TowerDeliveryLevel): string {
  if (level === 'poc') {
    return '目标是证实或证伪核心假设，回答「行不行、对不对」，而不是打磨工程完成度。把 bet 切小、优先跑能一锤定音的最小实验；允许采用明确标注的简化实现（临时写死的数据、不抽通用层、最小必要验证），但每个简化点都必须记入 Decisions 和 Final Handoff Summary 的「原型简化点」。验收与 review 重心放在「实验是否真实验证了假设、证据能否复现、有没有假阳性」，不因代码美观或缺少通用封装反复打回。绝不放宽红线（forbiddenScopes、不 push/不部署、不删改既有断言骗绿、验证诚实）。Final Handoff Summary 必须明确标注这是 PoC 及其简化点与适用范围，严禁描述成商业可用。';
  }
  if (level === 'commercial') {
    return '目标是经得起真实持续使用的正式产品质量，愿意为此投入更多时间、token 与评审成本。宁少而完整扎实，绝不为了凑 bet 数量牺牲完成度：冻结验收契约时必须覆盖正常路径、异常/失败路径、边界值、并发与幂等、持久化一致性以及受影响回归面；build 分支独立 reviewer 按发布标准严审边界条件、失败恢复与测试是否掩盖问题。收官时间预算不足时，宁可少合入一个已完整闭环的 bet，也不把未打磨半成品塞进 base 冒充交付（未熟分支干净放弃并写明原因）。红线与测试诚实绝不放宽；Final Handoff Summary 如实标注各能力的商用就绪度与残余风险。';
  }
  return '目标是拿出一段连贯、可现场演示或试玩的完整体验闭环，细致程度与成本均衡。优先保证演示主路径顺畅、视觉与文案/叙事自洽、交互流程无断点与穿帮；非主路径的边角边界缺陷记录进 Final Handoff Summary 的已知限制即可，不要为了每个小 P2 无限返工烧穿评审轮次或挤占其他 bet 预算。reviewer 重点审演示链路是否真实可跑、体验是否连贯、有无明显穿帮。红线与测试诚实绝不放宽；Final Handoff Summary 如实写明演示覆盖范围与已知未打磨边界，不夸大为零缺陷正式产品。';
}

export function isHumanPromptOrigin(origin: PromptOrigin | undefined): boolean {
  if (origin === undefined) return false;
  return (
    origin.kind === 'user' ||
    origin.kind === 'plugin_command' ||
    (origin.kind === 'skill_activation' && origin.trigger === 'user-slash')
  );
}

export function handoverDeadlineMs(handover: TowerHandoverState): number {
  return Date.parse(handover.deadlineAt);
}

export function handoverPhase(handover: TowerHandoverState, nowMs: number): 'running' | 'closing' {
  return nowMs >= handoverDeadlineMs(handover) ? 'closing' : 'running';
}

export const HANDOVER_SCHEDULE_MIN_DELAY_MS = 5_000;

export function handoverScheduleMaxLateMs(hours: number): number {
  return Math.min(30 * 60_000, Math.max(0, hours) * 1_800_000);
}

export function handoverAutoStopAtMs(handover: TowerHandoverState): number {
  return handoverDeadlineMs(handover) + HANDOVER_CLOSING_GRACE_MS;
}

export function isHandoverClosing(handover: TowerHandoverState, nowMs: number): boolean {
  return nowMs >= handoverDeadlineMs(handover);
}

export function isHandoverWorkerSpawnAllowed(
  handover: TowerHandoverState | undefined,
  nowMs: number,
): boolean {
  return handover === undefined || !isHandoverClosing(handover, nowMs);
}

export interface HandoverPermissionRestoreResult {
  readonly modeAfter: TowerHandoverState['permissionModeBefore'];
  readonly restored: boolean;
}

export function restoreHandoverPermissionMode(
  permissionMode: {
    readonly mode: TowerHandoverState['permissionModeBefore'];
    setMode(mode: TowerHandoverState['permissionModeBefore']): void;
  },
  handover: TowerHandoverState,
): HandoverPermissionRestoreResult {
  const currentMode = permissionMode.mode;
  if (handover.permissionModeBefore === 'auto') {
    return { modeAfter: currentMode, restored: currentMode === 'auto' };
  }
  if (currentMode !== 'auto') {
    return {
      modeAfter: currentMode,
      restored: currentMode === handover.permissionModeBefore,
    };
  }
  try {
    permissionMode.setMode(handover.permissionModeBefore);
    return { modeAfter: handover.permissionModeBefore, restored: true };
  } catch {
    return { modeAfter: currentMode, restored: false };
  }
}

export function handoverProgressFingerprint(
  state: TowerState,
  branchTips: ReadonlyMap<string, string | undefined>,
): string {
  return state.missions
    .map(
      (mission) =>
        `${mission.id}:${mission.status}:${mission.completionTip ?? ''}:${mission.tasks.filter((task) => task.done).length}:${branchTips.get(mission.branch) ?? ''}`,
    )
    .join('|');
}

export interface HandoverJournalBoard {
  readonly base: string;
  readonly openMissions: readonly TowerMission[];
  readonly liveAgents: readonly TowerRosterEntry[];
  readonly unreadInbox: number;
}

export async function writeHandoverJournalSeed(
  store: { readonly abs: (relPath: string) => string },
  handover: TowerHandoverState,
  board: HandoverJournalBoard,
): Promise<string> {
  const journalRel = join(TOWER_ROOT, HANDOVER_JOURNAL_FILE);
  try {
    await writeFile(store.abs(journalRel), renderHandoverJournalSeed(handover, board), 'utf8');
    return `Journal file: ${journalRel}`;
  } catch (error) {
    return `Warning: could not write initial ${journalRel} (${error instanceof Error ? error.message : String(error)}); create it yourself`;
  }
}

function renderHandoverJournalSeed(handover: TowerHandoverState, board: HandoverJournalBoard): string {
  const directions =
    handover.directions.length === 0
      ? '- (none supplied — derive directions from the meta goal and first-principles diagnosis)'
      : handover.directions.map((direction) => `- ${direction}`).join('\n');
  const forbidden =
    handover.forbiddenScopes === undefined || handover.forbiddenScopes.length === 0
      ? '(none beyond standing safety rules)'
      : handover.forbiddenScopes.map((glob) => `- ${glob}`).join('\n');
  const inheritedMissionLines =
    board.openMissions.length === 0
      ? ['- (no open missions at handover start)']
      : board.openMissions.slice(0, 20).map((mission) => {
          const done = mission.tasks.filter((task) => task.done).length;
          const total = mission.tasks.filter((task) => task.dropped !== true).length;
          const owner = mission.owner === undefined ? '' : `, owner ${mission.owner}`;
          const blockers = mission.blockers.length === 0 ? '' : `, blockers ${String(mission.blockers.length)}`;
          return `- ${mission.id} [${mission.status}/${mission.kind}] ${mission.title} — branch ${mission.branch}${owner}, tasks ${String(done)}/${String(total)}${blockers}`;
        });
  const liveAgentLines =
    board.liveAgents.length === 0
      ? ['- (no non-dead roster agents at handover start)']
      : board.liveAgents.slice(0, 20).map((agent) => {
          const mission = agent.missionId === undefined ? '' : ` mission ${agent.missionId}`;
          const target = agent.reviewTarget === undefined ? '' : ` reviewTarget ${agent.reviewTarget}`;
          const branch = agent.branch === undefined ? '' : ` branch ${agent.branch}`;
          return `- ${agent.name} (${agent.kind})${mission}${target}${branch}`;
        });
  return [
    '# Handover Journal',
    '',
    `Started: ${handover.startedAt}`,
    `Deadline: ${handover.deadlineAt}`,
    '',
    'Kept by the tower main agent across compaction and across the human absence. Keep each section concise, concrete, and evidence-backed so you can re-read it on every wake. Code enforces `forbiddenScopes` at merge time, freezes acceptance tasks against `task_drop`, forbids build self-review by `tower`, and locks restart until a human message arrives. Worker-authored field notes live in `.tower/HANDOVER-NOTES.md` (read via `tower.handover.notes()`; written ONLY by workers/reviewers via `tower.handover.note` — never edit this file yourself). Blocked remote push/gh-write/publish commands are auto-recorded by code into `.tower/HANDOVER-DEFERRED.md` — never edit that file yourself; mention notable pending items in `遗留风险与建议下一步` if helpful.',
    '',
    '## Frozen Charter (from the human at start; do not rewrite)',
    '',
    '### Vision',
    handover.vision,
    '',
    '### Delivery Level (产物交付级预期)',
    `${handoverDeliveryLevelLabel(handoverDeliveryLevel(handover))} — ${handoverDeliveryLevelGuidance(handoverDeliveryLevel(handover))}`,
    '',
    '### Red Lines (boundaries)',
    handover.boundaries.trim().length === 0 ? '(none stated beyond standing safety rules)' : handover.boundaries,
    '',
    '### Verification Commands (charter verifyCommands)',
    handover.verifyCommands === undefined || handover.verifyCommands.length === 0
      ? '(none declared)'
      : handover.verifyCommands.map((command) => `- \`${command}\``).join('\n'),
    '',
    '### Forbidden Scopes (code-enforced at merge)',
    forbidden,
    '',
    '### Supplied Directions (non-binding hints — accept, adapt, merge, defer, or decline)',
    directions,
    '',
    '## Inherited Live Board (point-in-time snapshot at handover start — refresh via tower.status, tower.missions, tower.inbox.list)',
    '',
    `Base branch: ${board.base}; base tip at start: ${handover.baseTipAtStart ?? '(unknown)'}; unread inbox for tower at start: ${String(board.unreadInbox)}`,
    '',
    'Open missions inherited at start (live work already on the board — take it over, do not restart it from zero):',
    ...inheritedMissionLines,
    '',
    'Roster agents with diedAt unset at handover start (verify actual running state with tower.status):',
    ...liveAgentLines,
    '',
    'Takeover rules: keep in-flight workers working (never cancel or respawn them merely to start fresh); finish review routing, escalations, and convergence of valuable inherited work first; apply full TDD + acceptance:true to NEW bets; verify inherited branches with independent review and verifyCommands before merge, and never widen forbiddenScopes to force an inherited branch through.',
    '',
    '## Meta Goal & Domain Principles',
    '',
    '(Meta goal: what this repo fundamentally exists to be. Domain standard: what "good" means by the domain\'s own first principles — cultural work has culture, research follows scientific rigor, coding understands real engineering. State how these were derived or which human words set them.)',
    '',
    '## Diagnosis (Current Gaps With Evidence)',
    '',
    '(Top-level numbered items with NO indent: 3–5 business gaps in plain domain / user / player language — what fails and why it hurts experience, culture, or scientific validity. Put file/line/schema code evidence in INDENTED sub-bullets underneath: the code exit report quotes top-level items verbatim and skips indented code evidence. Re-diagnose on the new baseline after each merge.)',
    '',
    '## Acceptance Contracts (Frozen Before Build)',
    '',
    '(Write ONE H3 heading per bet as "### Contract vN — M<id>：<中文业务目标一句话>" (add the mission M-id to the H3 right after tower.plan assigns it). That H3 label becomes the mission business title and goal description in the code exit report. Keep scope file lists, test commands, and concrete pass assertions in body bullets — the exit report does not print field/test details in business sections. Never loosen assertions to turn green — if a contract itself is wrong, void it explicitly here and create a new version.)',
    '',
    '## Decisions (including Declined Directions)',
    '',
    '(Top-level bullet per dated business ruling with NO indent — especially declining or reshaping a direction the human gave, abandoning a bet, or overriding a reviewer nit — with business reasons. Put pure code details in indented sub-bullets; top-level bullets are quoted verbatim in the exit report.)',
    '',
    '## Handoff Draft',
    '',
    '(Running shift log: append dated notes as work progresses — merges, in-flight state, evidence, and next step.)',
    '',
    '## Final Handoff Summary',
    '',
    '(Human-facing business handoff summary in Chinese (or the human\'s language). Code quotes THIS section verbatim at the top of the exit report. Refresh it after every merge and major trade-off so it is already current if a human message exits handover early. Write business meaning, not bare branch slugs.)',
    '',
    '### 交付结论',
    '(玩家/用户可感知的业务能力与体验变化总结：解决了什么真实业务痛点、现在能做什么/看到什么。用业务语言写，少堆字段名、Schema 或函数名。)',
    '',
    '### 合入提交链',
    '(按合入顺序编号：merge commit SHA — **任务ID** 中文业务名（玩家/用户能感知到的行为变化一句话，附 reviewer 结论）。写清业务语义，不要只写英文分支 slug 或字段名。)',
    '',
    '### 实际运行的验证',
    '(Checks you personally ran with exact commands and real exit/pass results, playtests/screenshots you actually inspected, and independent reviewer evidence. End with an explicit 未运行/未验证 line listing every declared verifyCommands or acceptance check NOT run to green — code treats unlisted/unproven checks as unverified.)',
    '',
    '### 变更/暂缓的方向与理由',
    '(Supplied or self-chosen directions adapted, deferred, or declined, with concrete evidence and reasons.)',
    '',
    '### 遗留风险与建议下一步',
    '(Known gaps, unmerged in-flight branches and their state, deployment/migration steps needed locally, and suggested next bets.)',
    '',
  ].join('\n');
}
