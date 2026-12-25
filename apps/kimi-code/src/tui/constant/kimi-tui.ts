import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import type { LocalizedText } from '#/tui/i18n';

export { DEFAULT_OAUTH_PROVIDER_NAME, OAUTH_LOGIN_REQUIRED_CODE, PRODUCT_NAME } from '#/constant/app';

export const LLM_NOT_SET_MESSAGE: LocalizedText = {
  en: 'LLM not set, send "/login" to login',
  zh: '还没有设置模型，运行 /login 登录',
};
export const NO_ACTIVE_SESSION_MESSAGE: LocalizedText = {
  en: 'No active session. Send a message to start one.',
  zh: '还没有会话。发送一条消息即可开始。',
};
export const CTRL_D_HINT: LocalizedText = {
  en: 'Press Ctrl+D again to exit',
  zh: '再按一次 Ctrl+D 退出',
};
export const CTRL_C_HINT: LocalizedText = {
  en: 'Press Ctrl+C again to exit',
  zh: '再按一次 Ctrl+C 退出',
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
export const EXIT_CONFIRM_WINDOW_MS = 1500;
export const MAX_AUTO_TITLE_ATTEMPTS = 3;
export const DOUBLE_ESC_WINDOW_MS = 600;

export const SESSION_LIST_PAGE_SIZE = 50;
export const UNDO_LIMIT_STATUS_TURN_ID = 'undo-limit-status';

export function isManagedUsageProvider(
  providerKey: string | undefined,
): providerKey is typeof DEFAULT_OAUTH_PROVIDER_NAME {
  return providerKey === DEFAULT_OAUTH_PROVIDER_NAME;
}
