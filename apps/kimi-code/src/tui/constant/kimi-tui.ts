import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import type { LocalizedText } from '#/tui/i18n';

export { DEFAULT_OAUTH_PROVIDER_NAME, OAUTH_LOGIN_REQUIRED_CODE, PRODUCT_NAME } from '#/constant/app';
export * from './exit-confirm';

export const LLM_NOT_SET_MESSAGE: LocalizedText = {
  en: 'LLM not set, send "/login" to login',
  zh: '还没有设置模型，运行 /login 登录',
};
export const NO_ACTIVE_SESSION_MESSAGE: LocalizedText = {
  en: 'No active session. Send a message to start one.',
  zh: '还没有会话。发送一条消息即可开始。',
};
export const SHUTTING_DOWN_HINT: LocalizedText = {
  en: 'Shutting down… (running shutdown hooks)',
  zh: '正在退出…（等待 Hook 运行完）',
};
export const MAIN_AGENT_ID = 'main';
export const OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE: LocalizedText = {
  en: 'OAuth login expired. Send /login to login.',
  zh: 'OAuth 登录已过期。运行 /login 重新登录。',
};
export const ERROR_STATUS_PREFIX: LocalizedText = { en: 'Error: ', zh: '错误：' };
export const TURN_INTERRUPTED_BY_USER_NOTICE: LocalizedText = {
  en: 'Interrupted by user',
  zh: '已手动中断',
};
export const PROVIDER_FILTERED_TURN_STOPPED_NOTICE: LocalizedText = {
  en: 'Turn stopped: provider safety policy blocked the response.',
  zh: '本轮已停止：供应商的安全策略拦截了回复。',
};
export const PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE: LocalizedText = {
  en: 'Turn stopped: prompt hook blocked the request.',
  zh: '本轮已停止：提示词 Hook 拦截了请求。',
};
export const TUI_MODE_SWITCH_BLOCKED_NOTICE: LocalizedText = {
  en: 'Close the active view and run /reload-tui to switch TUI mode, or restart Kimi Code.',
  zh: '要切换 TUI 模式，先关闭打开的面板再运行 /reload-tui，或重启 Kimi Code。',
};
export const SESSIONLESS_STARTUP_NOTICE: LocalizedText = {
  en: 'No session yet — one will be created on your first message.',
  zh: '还没有会话，发送第一条消息时会自动创建。',
};
export const TOWER_TEARDOWN_PROMPT =
  'Tear down the tower: call tower.teardown() via TowerExec and report what it did. It refuses to destroy dirty worktrees unless forced.';
export const HANDOVER_START_PROMPT = `The human wants to hand over product direction of a Tower workspace for a bounded window (handover mode / 交接模式). Tower may already be running with live missions, workers, and reviewers (or was just enabled via tower.on on top of existing persisted missions and branches — or a genuinely fresh board). Treat handover as taking over whatever live mission board and human objective already exist, NOT as restarting the project from zero: NEVER cancel, restart, or duplicate work that is already underway. Do NOT start handover yet — read the live board first, then collect and confirm the contract.

Upfront rule you MUST tell the human clearly in Chinese before calling AskUserQuestion (one short sentence): 交接开始后，你发来的任何一条消息（任何交互）都会立即退出交接模式、恢复原权限并给出交接简报；想看进度直接问主控就会触发退出交接。在跑的任务和 worker 会继续运行，由主控接管后续决策。

1. Read the LIVE TOWER STATE first (read-only, keep it quick, do not edit files or spawn/stop anything):
   - Via TowerExec call tower.status(), tower.missions() (open missions with id, title, kind, status, branch, owner, scope, tasks, blockers, deps), and tower.inbox.list() (unread escalations/blockers waiting on tower or human). Note non-dead roster workers/reviewers and what they are working on.
   - Read recent conversation messages to identify what objective the human was ALREADY pursuing with this Tower before typing /tower handover, plus git status / recent git log on base and README/AGENTS + package.json scripts (or Makefile/CI) to propose 2-4 real verifyCommands that exist in this repo.
   - Check which open missions' scope (and branch changed files via git diff --name-only where quick) would collide with candidate forbiddenScopes globs (especially DB schema/migration globs like drizzle/** for the red-line presets), because forbiddenScopes applies at merge time to ALL branches including ones started before handover.

2. Call AskUserQuestion ONCE with exactly these 3 questions (Chinese labels fine; short headers; 2-4 concrete candidate options each, Other enabled). Candidates MUST be built from the live board, existing missions and branches, current blockers, and the human's objective in this session — NEVER generic unrelated feature ideas when tasks are already running or missions already exist on the board. Put the default first so the human can accept all defaults with zero typing:
   - Q1 header "愿景": When open missions exist on the board OR the human already stated an objective in this session, First option MUST be "接着当前目标和在跑任务推进（默认）" — description: 接着人类既定目标和板上已有/在跑任务继续干，先收口已有成果、解决卡点，再按领域第一性原理决定下一步；描述里必须点名 1-3 个当前真实的 mission 标题（或人类既定目标）来贴住现场，不要写抽象口号。Then 2-3 tailored candidates grounded in the ACTUAL board, such as: "优先收口接近完成的在跑分支" (点名哪些具体 mission/分支集中评审、返工和合入), "优先清阻塞与未读升级问题" (点名当前 blocked 任务、inbox 里等待回复的 worker 卡点或 review 返工), and one tailored direction or improvement bet grounded in what the existing missions build toward. ONLY IF the mission board has zero open missions AND the human gave no prior objective, fall back to First option "由 Tower 按第一性原理推导（默认）" (主控按文化要有文化、科研要讲科学、coding 要懂 coding 定 Meta 目标并做 TDD 迭代) plus 1-3 repo-grounded candidates. In the question description note that optional direction hints are non-binding (主控可改造或否掉但须写明理由).
   - Q2 header "红线": First option MUST be "均衡（默认）" — description: 可砍旧功能出新，但绝不改数据库 schema、不 push 不部署、不碰共享服务与未授权付费接口。Then "稳妥" (绝不砍现有功能、绝不改 schema、不加新依赖，不 push 不部署) and "放开" (允许砍旧功能和改 schema/本地迁移，但绝不 push、不部署、不碰生产凭据或付费接口), plus Other for custom red lines. Where an open mission's scope or branch files overlap a preset's forbidden paths, mention that concrete mission ID in that option's description so the human sees the in-flight impact (for example: 在跑 M12 涉及 schema 路径，选此项后需把该改动移出分支才能合并). Identify real repo path globs for forbiddenScopes later.
   - Q3 header "时长": First option MUST be "8 小时（默认，睡一晚）". Then "4 小时", "12 小时", "24 小时" (Other for a custom number of hours).
   If the human's initial notes already state one of these three unambiguously, carry it into the confirmation card directly and ask only the remaining items (unasked red lines default to "均衡" with its matching forbiddenScopes).

3. Present the consolidated contract clearly: vision, a short LIVE BOARD takeover summary (open missions you inherit, running workers/reviewers, blockers/unread inbox needing attention), 红线 and concrete forbiddenScopes globs (code-enforced at merge on ALL branches — explicitly list any open mission colliding with them and that you will steer its worker to move those changes out or leave that mission unmerged), verifyCommands, duration and deadline, and standing safety rules (never push to remotes, open PRs, deploy, or touch staging/production; never stop or reset services, databases, containers, or agents you did not start; default zero paid external LLM/image generation calls unless explicitly budgeted here; never weaken tests to turn green). State both in the card text and in the confirmation question description that starting switches main permission to Never Ask (auto) AND 后续你发来的任何消息（任何交互）都会立即退出交接模式并恢复原权限. Then call AskUserQuestion once with 1 confirmation question (header "确认交接") offering "确认开始交接" and "修改红线或时长" (plus Other). If cancelled/dismissed, do not start: reply briefly that handover was cancelled and nothing was changed. If they choose to modify, apply their edits and confirm once more.

4. Only after explicit confirmation, call tower.handover.start({ vision, boundaries, directions, forbiddenScopes, verifyCommands, hours }) via TowerExec. Pass a non-empty vision string (if the continue-current default was picked, pass a concise string starting with "Continue current objective and in-flight missions, then re-diagnose from domain first principles: ..." naming the real current objective and key inherited missions; if first-principles default on an empty board was picked, start with "Derive meta goal from domain first principles: ..."); pass forbiddenScopes globs (omit if none); pass directions only for explicit non-binding human hints. If start fails (for example self-restart lock active or managed policy blocking auto mode), report the exact error to the user and do not claim handover started.

5. Once tower.handover.start succeeds, reply briefly in the user's language: confirm handover started, state the deadline and that permission is now Never Ask, point to .tower/HANDOVER.md, remind them again that 你之后发来的任何消息都会立即退出交接模式并给出交接简报, and state your takeover plan in one sentence. Then immediately TAKE OVER THE LIVE BOARD FIRST (refresh tower.status(), tower.missions(), and unread tower.inbox.list(), cross-check the Inherited Live Board section in .tower/HANDOVER.md): ack and answer pending worker escalations, spawn independent reviewers or merge already-completed missions that meet the charter, unblock in-flight work, and write your Meta Goal, domain principles, and evidence-backed diagnosis/triage of inherited work into .tower/HANDOVER.md. NEVER cancel or respawn running workers just because you took over, NEVER spawn new missions overlapping an in-flight worker's scope, and do NOT jump straight to a brand-new unrelated bet before tending to valuable in-flight work. Apply full TDD red-first and acceptance:true tasks to NEW bets you plan from here on; for inherited pre-handover missions, verify with independent review plus verifyCommands before merging and narrow, steer, or abandon them (with reasons in Decisions) only when justified. Whenever handover exits (human message, stop, or timeout), code prints a structured handoff report directly — do not restart handover yourself after it ends.`;
export const MAX_AUTO_TITLE_ATTEMPTS = 3;
export const DOUBLE_ESC_WINDOW_MS = 600;
export const EARLY_COMMANDS_TIMEOUT_MS = 2000;

export const SESSION_LIST_PAGE_SIZE = 50;
export const UNDO_LIMIT_STATUS_TURN_ID = 'undo-limit-status';

export function isManagedUsageProvider(
  providerKey: string | undefined,
): providerKey is typeof DEFAULT_OAUTH_PROVIDER_NAME {
  return providerKey === DEFAULT_OAUTH_PROVIDER_NAME;
}
