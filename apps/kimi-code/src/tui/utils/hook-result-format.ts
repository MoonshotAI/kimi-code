import type { HookResultEvent } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';

export function formatHookResultMarkdown(event: HookResultEvent): string {
  return `*${formatHookResultTitle(event)}*\n\n${formatHookResultBody(event)}`;
}

export function formatHookResultPlain(event: HookResultEvent): string {
  return `${formatHookResultTitle(event)}\n\n${formatHookResultBody(event)}`;
}

function formatHookResultTitle(event: HookResultEvent): string {
  return t({
    en: `${event.hookEvent} hook${event.blocked === true ? ' blocked' : ''}`,
    zh: `${event.hookEvent} Hook${event.blocked === true ? ' 已拦截' : ''}`,
  });
}

function formatHookResultBody(event: HookResultEvent): string {
  const content = event.content.trim();
  return content.length === 0 ? t({ en: '(empty)', zh: '（空）' }) : content;
}
