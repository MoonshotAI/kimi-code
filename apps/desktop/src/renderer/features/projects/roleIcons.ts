import type { AppProjectColor } from '../../core/api';
import type { IconName } from '../../ui/icons/icons';

const ICON_BY_ID = {
  'x-code': 'code',
  terminal: 'terminal',
  'x-tool': 'tool',
  'x-blocks': 'blocks',
  'x-pull': 'git-pull-request',
  branch: 'worktree-branch',
  merge: 'git-merge',
  'x-eye': 'eye',
  bug: 'bug',
  package: 'package',
  api: 'api',
  'x-mobile': 'device-mobile',
  laptop: 'device-laptop',
  cpu: 'cpu',
  robot: 'robot',
  todo: 'check-list',
  target: 'target',
  calendar: 'calendar',
  flag: 'flag',
  kanban: 'kanban',
  gauge: 'gauge',
  rocket: 'rocket',
  trophy: 'trophy',
  map: 'map',
  compass: 'compass',
  pencil: 'pencil',
  'file-text': 'file-text',
  translate: 'translate',
  'x-highlight': 'highlight',
  'x-type': 'typography',
  quote: 'quote',
  book: 'book-open',
  notebook: 'notebook',
  palette: 'palette',
  ruler: 'ruler',
  image: 'image',
  camera: 'camera',
  video: 'video',
  music: 'music',
  'x-database': 'database',
  histogram: 'histogram',
  'chart-pie': 'chart-pie',
  server: 'server',
  cloud: 'cloud',
  network: 'network',
  layers: 'layers',
  lock: 'lock',
  key: 'key',
  'full-access': 'full-access',
  search: 'search',
  microscope: 'microscope',
  'x-flask': 'flask',
  'test-tube': 'test-pipe',
  thinking: 'thinking',
  brain: 'brain',
  atom: 'atom',
  telescope: 'telescope',
  mail: 'mail',
  chat: 'message-circle',
  megaphone: 'speakerphone',
  bell: 'bell',
  phone: 'phone',
  microphone: 'microphone',
  users: 'users',
  globe: 'globe',
  briefcase: 'briefcase',
  building: 'building',
  home: 'home',
  cart: 'shopping-cart',
  card: 'credit-card',
  wallet: 'wallet',
  coins: 'coins',
  scales: 'scale',
  leaf: 'leaf',
  sun: 'sun',
  moon: 'moon',
  flame: 'flame',
  drop: 'droplet',
  mountain: 'mountain',
  plane: 'plane',
  puzzle: 'puzzle-piece',
  gift: 'gift',
  heart: 'heart',
  star: 'star-outline',
  coffee: 'coffee',
  gamepad: 'device-gamepad',
} as const satisfies Record<string, IconName>;

export type RoleIconGroupId =
  | 'code'
  | 'work'
  | 'writing'
  | 'data'
  | 'research'
  | 'communication'
  | 'business'
  | 'nature';

export interface RoleIconGroup {
  readonly id: RoleIconGroupId;
  readonly icons: readonly (keyof typeof ICON_BY_ID)[];
}

export const ROLE_ICON_GROUPS: readonly RoleIconGroup[] = [
  { id: 'code', icons: ['x-code', 'terminal', 'x-tool', 'x-blocks', 'x-pull', 'branch', 'merge', 'x-eye', 'bug', 'package', 'api', 'x-mobile', 'laptop', 'cpu', 'robot'] },
  { id: 'work', icons: ['todo', 'target', 'calendar', 'flag', 'kanban', 'gauge', 'rocket', 'trophy', 'map', 'compass'] },
  { id: 'writing', icons: ['pencil', 'file-text', 'translate', 'x-highlight', 'x-type', 'quote', 'book', 'notebook', 'palette', 'ruler', 'image', 'camera', 'video', 'music'] },
  { id: 'data', icons: ['x-database', 'histogram', 'chart-pie', 'server', 'cloud', 'network', 'layers', 'lock', 'key', 'full-access'] },
  { id: 'research', icons: ['search', 'microscope', 'x-flask', 'test-tube', 'thinking', 'brain', 'atom', 'telescope'] },
  { id: 'communication', icons: ['mail', 'chat', 'megaphone', 'bell', 'phone', 'microphone', 'users', 'globe'] },
  { id: 'business', icons: ['briefcase', 'building', 'home', 'cart', 'card', 'wallet', 'coins', 'scales'] },
  { id: 'nature', icons: ['leaf', 'sun', 'moon', 'flame', 'drop', 'mountain', 'plane', 'puzzle', 'gift', 'heart', 'star', 'coffee', 'gamepad'] },
];

export const ROLE_ICON_IDS: string[] = ROLE_ICON_GROUPS.flatMap((group) => group.icons);

export const ROLE_COLORS: readonly AppProjectColor[] = [
  'red',
  'rose',
  'pink',
  'violet',
  'indigo',
  'blue',
  'sky',
  'teal',
  'green',
  'lime',
  'yellow',
  'amber',
  'orange',
  'brown',
  'slate',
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
  red: 'var(--color-role-red)',
  rose: 'var(--color-role-rose)',
  pink: 'var(--color-role-pink)',
  violet: 'var(--color-role-violet)',
  indigo: 'var(--color-role-indigo)',
  blue: 'var(--color-role-blue)',
  sky: 'var(--color-role-sky)',
  teal: 'var(--color-role-teal)',
  green: 'var(--color-role-green)',
  lime: 'var(--color-role-lime)',
  yellow: 'var(--color-role-yellow)',
  amber: 'var(--color-role-amber)',
  orange: 'var(--color-role-orange)',
  brown: 'var(--color-role-brown)',
  slate: 'var(--color-role-slate)',
  grey: 'var(--color-role-grey)',
};

export function projectIconName(id: string | undefined): string {
  return isRoleIconId(id) ? roleIconName(id) : 'folder-closed';
}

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
