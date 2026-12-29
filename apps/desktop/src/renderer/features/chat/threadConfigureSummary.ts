import type { AppModel, AppProjectRole } from '../../core/api';
import type { ToolCall } from '../../core/client/types';
import { threadRole, threadStatusLabel } from '../projects/threadPresentation';
import { roleModelName } from '../projects/roleModels';
import { levelText, type Translate } from '../projects/settings/format';
import { titled } from '../projects/titleSpacing';
import { parseArgRecord, str } from './tool-calls/toolArgs';

const MAX_VALUE_LENGTH = 28;

function clip(value: string): string {
  return value.length > MAX_VALUE_LENGTH ? `${value.slice(0, MAX_VALUE_LENGTH - 1)}…` : value;
}

export function threadConfigureSummary(options: {
  tool: ToolCall;
  title: string;
  models: readonly AppModel[];
  roles: readonly AppProjectRole[];
  t: Translate;
}): { text: string; hint: string } {
  const { tool, title, models, roles, t } = options;
  const args = parseArgRecord(tool.arg) ?? {};
  const failed = tool.status === 'error';
  const state = tool.status === 'running' ? 'running' : 'ok';
  const parts: string[] = [];
  const fullParts: string[] = [];

  const push = (okText: string, runningText: string): void => {
    parts.push(state === 'running' ? runningText : okText);
    fullParts.push(okText);
  };

  const status = str(args.status);
  if (status === 'idle' || status === 'waiting_on_you' || status === 'done') {
    const label = threadStatusLabel(t, status);
    push(
      t('projects.activity.configure.status.ok', { status: label }),
      t('projects.activity.configure.status.running', { status: label }),
    );
  }
  const model = str(args.model);
  if (model !== undefined) {
    const name = clip(roleModelName(model, models));
    push(
      titled(t, 'projects.activity.configure.model.ok', { model: name }),
      titled(t, 'projects.activity.configure.model.running', { model: name }),
    );
  }
  const thinking = str(args.thinking);
  if (thinking !== undefined) {
    if (thinking === 'off') {
      push(t('projects.activity.configure.thinking.off.ok'), t('projects.activity.configure.thinking.off.running'));
    } else {
      const level = levelText(t, thinking);
      push(
        titled(t, 'projects.activity.configure.thinking.ok', { level }),
        titled(t, 'projects.activity.configure.thinking.running', { level }),
      );
    }
  }
  const role = str(args.role);
  if (role !== undefined) {
    const roleName = clip(threadRole({ role, roleName: undefined }, roles)?.name ?? role);
    push(
      titled(t, 'projects.activity.configure.role.ok', { role: roleName }),
      titled(t, 'projects.activity.configure.role.running', { role: roleName }),
    );
  }
  if (typeof args.role_prompt === 'string') {
    push(t('projects.activity.configure.rolePrompt.ok'), t('projects.activity.configure.rolePrompt.running'));
  }
  if (Array.isArray(args.disallowed_tools)) {
    push(t('projects.activity.configure.tools.ok'), t('projects.activity.configure.tools.running'));
  }
  if (str(args.title) !== undefined) {
    push(t('projects.activity.configure.title.ok'), t('projects.activity.configure.title.running'));
  }

  const line = (actions: string): string => (title ? t('projects.activity.configure.line', { actions, name: title }) : actions);
  const joinAll = (list: readonly string[]): string =>
    list.map((part, index) => (index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1))).join(t('projects.activity.configure.separator'));
  const collapse = (list: readonly string[]): string => {
    const [first, ...rest] = list;
    if (list.length >= 3 && first !== undefined) return t('projects.activity.configure.more', { action: first, n: rest.length });
    return joinAll(list);
  };
  const decorate = (actions: string): string => (failed && parts.length > 0 ? t('projects.activity.configure.failed', { actions }) : actions);

  if (parts.length === 0) {
    const fallback = t(`projects.activity.configure.fallback.${state}`);
    return { text: line(fallback), hint: line(fallback) };
  }
  const text = line(decorate(collapse(parts)));
  const hint = parts.length >= 3 ? line(decorate(joinAll(fullParts))) : text;
  return { text, hint };
}
