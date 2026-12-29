import type { AppModel, AppProjectRole } from '../../core/api';
import type { ToolCall } from '../../core/client/types';
import { threadRole, threadStatusLabel } from '../projects/threadPresentation';
import { roleModelName } from '../projects/roleModels';
import { levelText, type Translate } from '../projects/settings/format';
import { titled } from '../projects/titleSpacing';
import { parseArgRecord, str } from './tool-calls/toolArgs';

type ConfigureState = 'ok' | 'running' | 'failed';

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
}): string {
  const { tool, title, models, roles, t } = options;
  const args = parseArgRecord(tool.arg) ?? {};
  const state: ConfigureState = tool.status === 'error' ? 'failed' : tool.status === 'running' ? 'running' : 'ok';
  const parts: string[] = [];

  const status = str(args.status);
  if (status === 'idle' || status === 'waiting_on_you' || status === 'done') {
    parts.push(t(`projects.activity.configure.status.${state}`, { status: threadStatusLabel(t, status) }));
  }
  const model = str(args.model);
  if (model !== undefined) {
    parts.push(titled(t, `projects.activity.configure.model.${state}`, { model: clip(roleModelName(model, models)) }));
  }
  const thinking = str(args.thinking);
  if (thinking !== undefined) {
    parts.push(titled(t, `projects.activity.configure.thinking.${state}`, { level: levelText(t, thinking) }));
  }
  const role = str(args.role);
  if (role !== undefined) {
    const roleName = threadRole({ role, roleName: undefined }, roles)?.name ?? role;
    parts.push(titled(t, `projects.activity.configure.role.${state}`, { role: clip(roleName) }));
  }
  if (typeof args.role_prompt === 'string') {
    parts.push(t(`projects.activity.configure.rolePrompt.${state}`));
  }
  if (Array.isArray(args.disallowed_tools)) {
    parts.push(t(`projects.activity.configure.tools.${state}`));
  }
  if (str(args.title) !== undefined) {
    parts.push(t(`projects.activity.configure.title.${state}`));
  }

  const actions = parts.length > 0
    ? parts.map((part, index) => (index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1))).join(t('projects.activity.configure.separator'))
    : t(`projects.activity.configure.fallback.${state}`);
  return title ? t('projects.activity.configure.line', { actions, name: title }) : actions;
}
