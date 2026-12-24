import type { AppProjectColor } from '@moonshot-ai/app-core/api';

const ICON_BY_ID = {
  'x-code': 'code',
  terminal: 'terminal',
  'x-tool': 'tool',
  'x-blocks': 'blocks',
  'x-pull': 'git-pull-request',
  'x-eye': 'eye',
  todo: 'check-list',
  target: 'target',
  search: 'search',
  microscope: 'microscope',
  'x-flask': 'flask',
  thinking: 'thinking',
  pencil: 'pencil',
  'file-text': 'file-text',
  translate: 'translate',
  mail: 'mail',
  'x-highlight': 'highlight',
  'x-type': 'typography',
  image: 'image',
  'x-mobile': 'device-mobile',
  'full-access': 'full-access',
  'x-database': 'database',
  histogram: 'histogram',
  server: 'server',
} as const satisfies Record<string, string>;

export const ROLE_ICON_IDS: string[] = Object.keys(ICON_BY_ID);

export const ROLE_COLORS: readonly AppProjectColor[] = [
  'blue',
  'indigo',
  'violet',
  'pink',
  'rose',
  'green',
  'teal',
  'grey',
];

export const DEFAULT_ROLE_ICON = 'thinking';
export const DEFAULT_ROLE_COLOR: AppProjectColor = 'teal';

export function isRoleIconId(id: string | undefined): boolean {
  return id !== undefined && Object.hasOwn(ICON_BY_ID, id);
}

export function roleIconName(id: string | undefined): string {
  const known = isRoleIconId(id) ? (id as keyof typeof ICON_BY_ID) : DEFAULT_ROLE_ICON;
  return ICON_BY_ID[known];
}

const COLOR_VARS: Record<AppProjectColor, string> = {
  blue: 'var(--color-role-blue)',
  indigo: 'var(--color-role-indigo)',
  violet: 'var(--color-role-violet)',
  pink: 'var(--color-role-pink)',
  rose: 'var(--color-role-rose)',
  green: 'var(--color-role-green)',
  teal: 'var(--color-role-teal)',
  grey: 'var(--color-role-grey)',
};

export function roleColorVar(color: string | undefined): string {
  return COLOR_VARS[ROLE_COLORS.find((c) => c === color) ?? 'grey'];
}

export function suggestRoleLook(
  taken: readonly { icon?: string; color?: string }[],
): { icon: string; color: AppProjectColor } {
  const icons = new Set(taken.map((r) => r.icon));
  const colors = new Set(taken.map((r) => r.color));
  return {
    icon:
      [DEFAULT_ROLE_ICON, ...ROLE_ICON_IDS].find((id) => !icons.has(id)) ?? DEFAULT_ROLE_ICON,
    color:
      [DEFAULT_ROLE_COLOR, ...ROLE_COLORS].find((c) => !colors.has(c)) ?? DEFAULT_ROLE_COLOR,
  };
}
