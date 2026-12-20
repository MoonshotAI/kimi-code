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
export const HANDOVER_START_PROMPT = `The human wants to hand over product direction to Tower for a bounded window (handover mode / 交接模式). Do NOT start it yet — collect and confirm the contract first. This works even if the human provides no specific feature wishes at all.

Upfront rule you MUST tell the human clearly in Chinese before calling AskUserQuestion (one short sentence): 交接开始后，你发来的任何一条消息（任何交互）都会立即退出交接模式、恢复原权限并给出交接简报；想看进度直接问主控就会触发退出交接。

1. Do a brief read-only scan of the project (README/AGENTS, package.json scripts or Makefile/CI workflow for standard verification commands, recent git log, active plan docs if present, current tower state via tower.status()) to ground your candidate options and propose 2-4 baseline verification commands (verifyCommands, e.g. lint/typecheck/test commands that exist in this repo). Keep this quick; do not edit anything.
2. Call AskUserQuestion ONCE with exactly these 3 questions (Chinese labels are fine; keep each header short), each with 2-4 concrete candidate options and allowing Other free text. Put the recommended default first so the human can accept all defaults with zero typing:
   - Q1 header "愿景": First option MUST be "由 Tower 按第一性原理推导（默认）" — description: 主控按领域本质（文化要有文化、科研要讲科学、coding 要懂 coding）定 Meta 目标，自主诊断 repo 哪里不达标、先定验收标准做 TDD 再迭代。Then offer 1-3 tailored one-sentence vision candidates grounded in the repo and the human's input. Mention via question description that optional direction hints are non-binding and can be included in vision text.
   - Q2 header "红线": Ask which red lines Tower must never cross. First option MUST be "均衡（默认）" — description: 可砍旧功能出新，但绝不改数据库 schema、不 push 不部署、不碰共享服务与未授权付费接口。Then "稳妥" (绝不砍现有功能、绝不改 schema、不加新依赖，不 push 不部署) and "放开" (允许砍旧功能和改 schema/本地迁移，但绝不 push、不部署、不碰生产凭据或付费接口). User can write custom red lines via Other. When a preset or custom red line forbids DB schema changes or specific directories, identify the repo's real schema/migration path globs (for example drizzle/**) to pass as forbiddenScopes later.
   - Q3 header "时长": First option MUST be "8 小时（默认，睡一晚）". Then "4 小时", "12 小时", "24 小时" (Other for a custom number of hours).
   If the human's message below already states one of these three unambiguously, carry it into the confirmation card directly and ask only the remaining items (for unasked red-line items default to "均衡" and the matching forbiddenScopes derived from the repo).
3. Present the consolidated contract clearly: vision (or that Tower will derive the Meta Goal from first principles), 红线 (merged red-line rules) and concrete forbiddenScopes globs (code-enforced at merge), 验证命令 verifyCommands (the baseline commands to run on merges, user can edit via Other), duration and resulting deadline, and standing safety rules (never push to remotes, open PRs, deploy, or touch staging/production; never stop or reset services, databases, containers, or agents you did not start; default zero paid external LLM/image generation calls unless explicitly budgeted here; never weaken tests or drop acceptance tasks to turn green). Explicitly state both in the card text and in the confirmation question description that starting switches main permission to Never Ask (auto) AND 后续你发来的任何消息（任何交互）都会立即退出交接模式并恢复原权限. Then call AskUserQuestion once with 1 confirmation question (header "确认交接") offering "确认开始交接" and "修改红线或时长" (plus Other). If the user cancels/dismisses, do not start: reply briefly that handover was cancelled and nothing was changed. If they choose to modify, apply their edits and confirm once more.
4. Only after explicit confirmation, call tower.handover.start({ vision, boundaries, directions, forbiddenScopes, verifyCommands, hours }) via TowerExec (boundaries = the agreed red-line rules text; verifyCommands = the confirmed baseline verification commands from step 3). Pass a non-empty vision string (if the human picked "由 Tower 按第一性原理推导（默认）", pass a concise provisional meta-goal description starting with "Derive meta goal from domain first principles: ..." based on your read of the repo); pass forbiddenScopes globs you identified for forbidden paths (omit if none); pass directions only if the human explicitly mentioned direction hints (non-binding hints, not obligations). If start fails (for example self-restart lock active or managed policy blocking auto mode), report the exact error to the user and do not claim handover started.
5. Once tower.handover.start succeeds, reply briefly in the user's language: confirm handover (交接模式) has started, state the deadline and that permission is now Never Ask, point to .tower/HANDOVER.md for the journal, remind them again that 你之后发来的任何消息都会立即退出交接模式并给出交接简报, and explain your loop in one sentence (meta goal and domain standard -> concrete diagnosis -> acceptance tests first with TDD -> implementation and independent review -> re-diagnose). Then immediately begin your Step 0/Step 1 (write Meta Goal & domain principles and initial evidence-backed diagnosis into .tower/HANDOVER.md, then plan and dispatch the first acceptance-first bet). Note: whenever handover exits (human message, stop, or timeout), code prints a structured handoff report directly — do not try to restart handover yourself after it ends.`;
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
