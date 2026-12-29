import type { AppModel, AppProjectRoleAccess, AppProjectRoleModel } from '../../core/api';
import { fullAccess, isToolOn, ROLE_TOOLS, serverAccess, TOOL_GROUPS, withToolsOff, type RoleTool } from './roleAccess';
import { roleModelName } from './roleModels';
import { levelText, type Translate } from './settings/format';

export interface RoleChangeLine {
  key: string;
  name?: string;
  detail?: string;
}

const linesOf = (text: string | undefined): string[] => (text ?? '').split('\n').filter((line) => line.trim() !== '');

function splitLast(line: string, separator: string): [string, string | undefined] {
  const at = line.lastIndexOf(separator);
  return at < 0 ? [line, undefined] : [line.slice(0, at), line.slice(at + separator.length)];
}

export function readRoleModels(text: string | undefined): AppProjectRoleModel[] {
  return linesOf(text).map((line) => {
    const [model, levels] = splitLast(line, ' · ');
    if (levels === undefined) return { model };
    const [from, to = from] = levels.split('–');
    return { model, from, to };
  });
}

export function readRoleAccess(text: string | undefined): AppProjectRoleAccess {
  const access = fullAccess();
  linesOf(text).forEach((line, index, all) => {
    const [name, value = ''] = splitLast(line.trimEnd().endsWith(':') ? `${line.trimEnd()} ` : line, ': ');
    const items = value.split(', ').filter(Boolean);
    const groups = TOOL_GROUPS.filter((group) => items.includes(group));
    if (index === 0 && name === 'off' && groups.length === items.length) access.off = groups;
    else if (index <= 1 && name === 'off tools') access.offTools = items;
    else if (index === all.length - 1 && name === 'new servers') access.newServers = value === 'all';
    else access.servers[name] = value === 'all' || value === 'none' ? value : items;
  });
  return withToolsOff(access, access.off, access.offTools ?? []);
}

export function effortRangeText(t: Translate, entry: AppProjectRoleModel): string {
  const from = entry.from ?? entry.to;
  const to = entry.to ?? entry.from;
  if (from === undefined || to === undefined) return '';
  const fromLabel = levelText(t, from);
  return from === to ? fromLabel : `${fromLabel}–${levelText(t, to)}`;
}

export function modelChangeLines(
  t: Translate,
  before: readonly AppProjectRoleModel[],
  after: readonly AppProjectRoleModel[],
  models: readonly AppModel[],
): RoleChangeLine[] {
  const key = (name: string) => `projects.activity.roleModel.${name}`;
  const nameOf = (entry: AppProjectRoleModel) => roleModelName(entry.model, models);
  const wrapped = (text: string): string => (text === '' ? '' : t(key('withDetail'), { detail: text }));
  if (after.length === 0) return before.length === 0 ? [] : [{ key: key('sameAsProject') }];
  const old = new Map(before.map((entry) => [entry.model, entry]));
  const now = new Set(after.map((entry) => entry.model));
  const lines: RoleChangeLine[] = [];
  for (const entry of before) if (!now.has(entry.model)) lines.push({ key: key('removed'), name: nameOf(entry) });
  after.forEach((entry) => {
    const known = old.get(entry.model);
    if (known === undefined) {
      lines.push({ key: key('added'), name: nameOf(entry), detail: wrapped(effortRangeText(t, entry)) });
    } else if (known.from !== entry.from || known.to !== entry.to) {
      const change = `${effortRangeText(t, known) || '—'} → ${effortRangeText(t, entry) || '—'}`;
      lines.push({ key: key('range'), name: nameOf(entry), detail: wrapped(change) });
    }
  });
  const kept = before.filter((entry) => now.has(entry.model)).map((entry) => entry.model);
  const appended = after.slice(0, kept.length).every((entry, index) => entry.model === kept[index]);
  if (!appended && after.length > 1) lines.push({ key: key('order'), name: after.map(nameOf).join(', ') });
  return lines;
}

export function toolChangeLines(t: Translate, before: AppProjectRoleAccess, after: AppProjectRoleAccess): RoleChangeLine[] {
  const key = (name: string) => `projects.activity.roleTool.${name}`;
  const lines: RoleChangeLine[] = [];
  const unknown = (access: AppProjectRoleAccess): RoleTool[] =>
    (access.offTools ?? []).filter((name) => !ROLE_TOOLS.some((tool) => tool.name === name)).map((name) => ({ id: '', name }));
  const tools = [...ROLE_TOOLS, ...[...unknown(before), ...unknown(after)].filter((tool, index, all) => all.findIndex(({ name }) => name === tool.name) === index)];
  for (const tool of tools) {
    const on = isToolOn(after, tool);
    if (on === isToolOn(before, tool)) continue;
    lines.push({ key: key(on ? 'on' : 'off'), name: toolRecordName(t, tool) });
  }
  const names = new Set([...Object.keys(before.servers), ...Object.keys(after.servers)]);
  for (const name of names) {
    const now = serverAccess(after, name);
    if (JSON.stringify(now) === JSON.stringify(serverAccess(before, name))) continue;
    if (now === 'all') lines.push({ key: key('serverAll'), name });
    else if (now === 'none') lines.push({ key: key('serverNone'), name });
    else lines.push({ key: key('serverSome'), name, detail: t('projectDetails.roleTools.count', { n: now.length }, now.length) });
  }
  if (before.newServers !== after.newServers) {
    lines.push({ key: key(after.newServers ? 'on' : 'off'), name: t('projectDetails.roleTools.allowNew') });
  }
  return lines;
}

export function toolRecordName(t: Translate, tool: RoleTool): string {
  return tool.id === 'browser' ? t('projectDetails.roleTools.tools.browser') : tool.name;
}

export function changeLineText(t: Translate, line: RoleChangeLine): string {
  return t(line.key, { name: line.name ?? '', detail: line.detail ?? '' });
}
