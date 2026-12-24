import { dump as dumpYaml } from 'js-yaml';

import { parseFrontmatter } from '#/_base/text/frontmatter';
import { Error2, ErrorCodes } from '#/errors';

import type { WriteProjectRoleInput } from './projectStore';
import type {
  ProjectColor,
  ProjectIconId,
  ProjectRoleEntry,
  ProjectRoleModel,
  RoleFieldChange,
} from './projectTypes';
import {
  allowsEverything,
  changeRoleAccess,
  describeRoleAccess,
  describeRoleModels,
  fixedModel,
  NO_ACCESS,
  readRoleAccess,
  readRoleModels,
  requireRoleModels,
} from './roleFields';

export const PROJECT_COLORS: readonly ProjectColor[] = [
  'blue',
  'indigo',
  'violet',
  'pink',
  'rose',
  'green',
  'teal',
  'grey',
];

const ROLE_ICONS: readonly ProjectIconId[] = [
  'x-code',
  'terminal',
  'x-tool',
  'x-blocks',
  'x-pull',
  'x-eye',
  'todo',
  'target',
  'search',
  'microscope',
  'x-flask',
  'thinking',
  'pencil',
  'file-text',
  'translate',
  'mail',
  'x-highlight',
  'x-type',
  'image',
  'x-mobile',
  'full-access',
  'x-database',
  'histogram',
  'server',
];

const ICON_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const ROLE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_ROLE_IDS: ReadonlySet<string> = new Set(['new']);
const MAX_ROLE_NAME = 60;
const FALLBACK_ROLE_ID = 'role';

const REVIEW_TEXT_EN = `Read the whole diff before commenting. Look for wrong behaviour first, then missing tests. Give the file, the line and how to trigger each problem.

Check these every time:
- Time zones and end dates
- Empty, very long and right-to-left text
- What happens when the network drops halfway

Leave style alone unless it hides a mistake. If nothing is wrong, say so in one line.`;

const REVIEW_TEXT_ZH = `先读完整个改动再提意见。先找错误的行为，再找缺少的测试。每个问题都写明文件、行号和触发方法。

每次都要检查：
- 时区和结束日期
- 空文本、很长的文本和从右到左书写的文本
- 网络中途断开时会怎样

不评论代码风格，除非它掩盖了错误。没有问题就用一句话说明。`;

interface DefaultRole {
  readonly id: string;
  readonly icon: ProjectIconId;
  readonly color: ProjectColor;
  readonly en: RoleText;
  readonly zh: RoleText;
}

interface RoleText {
  readonly name: string;
  readonly whenToUse: string;
  readonly prompt: string;
}

const DEFAULT_ROLES: readonly DefaultRole[] = [
  {
    id: 'implementer',
    icon: 'x-code',
    color: 'blue',
    en: {
      name: 'Implementer',
      whenToUse: 'For work that changes code.',
      prompt: 'Make the smallest change that solves the problem. Run the tests before you finish.',
    },
    zh: {
      name: '开发',
      whenToUse: '需要修改代码的工作。',
      prompt: '用最小的改动解决问题。完成前先运行测试。',
    },
  },
  {
    id: 'reviewer',
    icon: 'x-eye',
    color: 'violet',
    en: {
      name: 'Reviewer',
      whenToUse: 'When a change is finished, or a branch needs a second look.',
      prompt: REVIEW_TEXT_EN,
    },
    zh: {
      name: '评审',
      whenToUse: '改动完成后，或者某个分支需要再看一遍时。',
      prompt: REVIEW_TEXT_ZH,
    },
  },
  {
    id: 'researcher',
    icon: 'microscope',
    color: 'teal',
    en: {
      name: 'Researcher',
      whenToUse: 'For questions to answer before anyone writes code.',
      prompt: 'Answer from the code and the docs. Give a source for each claim.',
    },
    zh: {
      name: '调研',
      whenToUse: '动手写代码之前需要先弄清楚的问题。',
      prompt: '根据代码和文档回答。每个结论都给出来源。',
    },
  },
  {
    id: 'writer',
    icon: 'pencil',
    color: 'pink',
    en: {
      name: 'Writer',
      whenToUse: 'For docs, release notes and text in the app.',
      prompt: 'Write for someone who has never used the app. One idea in each sentence.',
    },
    zh: {
      name: '写作',
      whenToUse: '文档、更新说明和应用里的文字。',
      prompt: '写给从没用过这个应用的人看。一句话只说一件事。',
    },
  },
];

export function compareRoles(a: ProjectRoleEntry, b: ProjectRoleEntry): number {
  const place = (role: ProjectRoleEntry): number => {
    const index = DEFAULT_ROLES.findIndex(({ id }) => id === role.id);
    return index < 0 ? DEFAULT_ROLES.length : index;
  };
  return place(a) - place(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export function defaultRoleFiles(
  locale: string | undefined,
): readonly { readonly id: string; readonly text: string }[] {
  const zh = locale?.toLowerCase().startsWith('zh') === true;
  return DEFAULT_ROLES.map((role) => {
    const text = zh ? role.zh : role.en;
    return {
      id: role.id,
      text: serializeRole(undefined, { ...text, icon: role.icon, color: role.color }),
    };
  });
}

export function isProjectColor(value: unknown): value is ProjectColor {
  return PROJECT_COLORS.includes(value as ProjectColor);
}

export function isIconId(value: unknown): value is ProjectIconId {
  return typeof value === 'string' && ICON_ID_PATTERN.test(value);
}

export function requireIconId(value: string): ProjectIconId {
  if (!ICON_ID_PATTERN.test(value)) throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid icon "${value}"`);
  return value;
}

export function requireProjectColor(value: string): ProjectColor {
  const color = PROJECT_COLORS.find((item) => item === value);
  if (color === undefined) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Invalid color "${value}": expected one of ${PROJECT_COLORS.join(', ')}`,
    );
  }
  return color;
}

export function kebab(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll(/[\u0300-\u036F]/g, '')
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
    .replaceAll(/-+$/g, '');
}

export function newRoleId(name: string, taken: readonly string[]): string {
  const base = kebab(name) || FALLBACK_ROLE_ID;
  const used = new Set(taken.map((id) => id.toLowerCase()));
  if (!used.has(base) && !RESERVED_ROLE_IDS.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${String(suffix)}`;
    if (!used.has(candidate)) return candidate;
  }
}

export function isRoleId(id: string): boolean {
  return ROLE_ID_PATTERN.test(id);
}

export function findRole(
  roles: readonly ProjectRoleEntry[],
  idOrName: string,
): ProjectRoleEntry | undefined {
  const wanted = idOrName.trim().replace(/\.md$/i, '');
  const folded = wanted.toLowerCase();
  return (
    roles.find((role) => role.id === wanted) ??
    roles.find((role) => role.name === wanted) ??
    roles.find((role) => role.id.toLowerCase() === folded || role.name.toLowerCase() === folded)
  );
}

/** Without the block at its top the file says nothing about models and tools, whatever it said before. */
export function hasRoleFields(raw: string): boolean {
  return isRecord(parseFrontmatter(raw).data);
}

export function parseRole(id: string, raw: string, updatedAt: number): ProjectRoleEntry {
  const { data, body } = parseFrontmatter(raw);
  const fields = isRecord(data) ? data : {};
  const whenToUse = text(fields['whenToUse']);
  const icon = fields['icon'];
  const color = fields['color'];
  const tools = list(fields['tools']);
  const disallowedTools = list(fields['disallowedTools']);
  const models = readRoleModels(fields);
  const model = models[0]?.model;
  const thinking = models.length === 0 ? text(fields['thinking']) : (models[0]?.to ?? models[0]?.from);
  const access = readRoleAccess(fields['access']);
  return {
    id,
    name: text(fields['name']) ?? id,
    file: `${id}.md`,
    description: text(fields['description']) ?? '',
    ...(whenToUse === undefined ? {} : { whenToUse }),
    ...(isIconId(icon) ? { icon } : {}),
    ...(isProjectColor(color) ? { color } : {}),
    ...(tools === undefined || (tools.length === 1 && tools[0] === '*') ? {} : { tools }),
    ...(disallowedTools === undefined ? {} : { disallowedTools }),
    models,
    ...(model === undefined ? {} : { model }),
    ...(thinking === undefined ? {} : { thinking }),
    ...(access === undefined ? {} : { access }),
    ...(access === NO_ACCESS ? { accessUnreadable: true } : {}),
    prompt: body.trim(),
    raw,
    updatedAt,
  };
}

export function serializeRole(existingRaw: string | undefined, input: WriteProjectRoleInput): string {
  if (input.raw !== undefined) return input.raw;
  const existing = existingRaw === undefined ? { data: {}, body: '' } : parseFrontmatter(existingRaw);
  const fields: Record<string, unknown> = { ...(isRecord(existing.data) ? existing.data : {}) };
  if (input.name !== undefined) fields['name'] = requireRoleName(input.name);
  assign(fields, 'description', input.description);
  assign(fields, 'whenToUse', input.whenToUse);
  assign(fields, 'icon', input.icon === undefined || input.icon === '' ? input.icon : requireIconId(input.icon));
  assign(fields, 'color', input.color === undefined ? undefined : requireProjectColor(input.color));
  assignList(fields, 'tools', input.tools);
  assignList(fields, 'disallowedTools', input.disallowedTools);
  assignModels(fields, input);
  if (input.access === null) delete fields['access'];
  else if (input.access !== undefined) assignAccess(fields, input.access);
  else if (input.accessChange !== undefined) {
    assignAccess(fields, changeRoleAccess(readRoleAccess(fields['access']), input.accessChange));
  }
  const prompt = (input.prompt ?? existing.body).trim();
  const yaml = dumpYaml(fields, { lineWidth: 120, noRefs: true }).trimEnd();
  return `---\n${yaml}\n---\n\n${prompt}\n`;
}

export function unusedAppearance(roles: readonly ProjectRoleEntry[]): {
  readonly icon: ProjectIconId;
  readonly color: ProjectColor;
} {
  return {
    icon: leastUsed(ROLE_ICONS, roles.map((role) => role.icon)),
    color: leastUsed(PROJECT_COLORS, roles.map((role) => role.color)),
  };
}

function changeTexts(
  role: ProjectRoleEntry | undefined,
  listsModels: boolean,
): Readonly<Partial<Record<RoleFieldChange['field'], string>>> {
  return {
    name: role?.name,
    whenToUse: role?.whenToUse,
    ...(listsModels
      ? { models: describeRoleModels(role?.models ?? []) }
      : { model: role?.model, thinking: role?.thinking }),
    tools: describeRoleAccess(role?.access),
    prompt: role?.prompt,
    icon: role?.icon,
    color: role?.color,
  };
}

/** Anything but one model with one level or none. */
function needsModelList(role: ProjectRoleEntry | undefined): boolean {
  const [first, ...rest] = role?.models ?? [];
  return rest.length > 0 || first?.from !== first?.to;
}

export function diffRole(
  before: ProjectRoleEntry | undefined,
  after: ProjectRoleEntry,
): readonly RoleFieldChange[] {
  const listsModels = needsModelList(before) || needsModelList(after);
  const old = changeTexts(before, listsModels);
  const now = changeTexts(after, listsModels);
  return (Object.keys(now) as RoleFieldChange['field'][]).flatMap((field) => {
    const previous = old[field] || undefined;
    const next = now[field] || undefined;
    if (previous === next) return [];
    return [
      {
        field,
        ...(previous === undefined ? {} : { before: previous }),
        ...(next === undefined ? {} : { after: next }),
      },
    ];
  });
}

function requireRoleName(raw: string): string {
  const name = raw.trim();
  if (name.length === 0) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, 'Role name must not be empty');
  }
  if (name.length > MAX_ROLE_NAME) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Role name must have at most ${String(MAX_ROLE_NAME)} characters`,
    );
  }
  return name;
}

function assign(fields: Record<string, unknown>, key: string, value: string | undefined): void {
  if (value === undefined) return;
  const trimmed = value.trim();
  if (trimmed.length === 0) delete fields[key];
  else fields[key] = trimmed;
}

/** `model` and `thinking` are the short form: they replace the list by one entry with one level. */
function assignModels(fields: Record<string, unknown>, input: WriteProjectRoleInput): void {
  let models: readonly ProjectRoleModel[] = readRoleModels(fields);
  let thinking = models.length === 0 ? text(fields['thinking']) : undefined;
  if (input.models !== undefined) {
    models = requireRoleModels(input.models);
    thinking = undefined;
  } else if (input.model !== undefined || input.thinking !== undefined) {
    const model = input.model === undefined ? models[0]?.model : text(input.model);
    thinking = input.thinking === undefined ? (thinking ?? models[0]?.to ?? models[0]?.from) : text(input.thinking);
    models = model === undefined ? [] : [fixedModel(model, thinking)];
  }
  delete fields['model'];
  delete fields['thinking'];
  delete fields['models'];
  if (models.length > 0) fields['models'] = models;
  else if (thinking !== undefined) fields['thinking'] = thinking;
}

function assignAccess(fields: Record<string, unknown>, input: NonNullable<WriteProjectRoleInput['access']>): void {
  const access = readRoleAccess(input)!;
  const isDefault = allowsEverything(access) && Object.keys(access.servers).length === 0;
  if (isDefault) delete fields['access'];
  else fields['access'] = access;
}

function assignList(
  fields: Record<string, unknown>,
  key: string,
  value: readonly string[] | undefined,
): void {
  if (value === undefined) return;
  if (value.length === 0) delete fields[key];
  else fields[key] = [...value];
}

function leastUsed<T>(options: readonly T[], used: readonly (T | undefined)[]): T {
  const count = (option: T): number => used.filter((item) => item === option).length;
  return options.reduce((best, option) => (count(option) < count(best) ? option : best));
}

function text(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function list(value: unknown): readonly string[] | undefined {
  const items = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : undefined;
  return items
    ?.filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
