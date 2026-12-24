import type { IconName } from '../ui/icons/icons';

export type SettingsTab =
  | 'general'
  | 'browser'
  | 'agent'
  | 'account'
  | 'providers'
  | 'hosts'
  | 'remoteControl'
  | 'worktrees'
  | 'advanced'
  | 'lab'
  | 'archived'
  | 'shortcuts';

export interface SettingsTabDef {
  id: SettingsTab;
  labelKey: string;
  icon: IconName;
}

export interface SettingsNavTab extends SettingsTabDef {
  kind: 'tab';
  desktopOnly?: boolean;
}

export interface SettingsNavLink {
  kind: 'link';
  id: 'extensions';
  labelKey: string;
  icon: IconName;
  externalIcon: IconName;
}

export type SettingsNavItem = SettingsNavTab | SettingsNavLink;

export type SettingsNavGroupId = 'basics' | 'connections' | 'about';

export interface SettingsNavGroup {
  id: SettingsNavGroupId;
  items: readonly SettingsNavItem[];
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: 'basics',
    items: [
      { kind: 'tab', id: 'general', labelKey: 'settings.tabs.general', icon: 'sliders' },
      { kind: 'tab', id: 'account', labelKey: 'settings.tabs.account', icon: 'user' },
      { kind: 'tab', id: 'agent', labelKey: 'settings.tabs.agent', icon: 'robot' },
      { kind: 'tab', id: 'providers', labelKey: 'settings.tabs.providers', icon: 'bolt' },
    ],
  },
  {
    id: 'connections',
    items: [
      { kind: 'tab', id: 'hosts', labelKey: 'settings.tabs.hosts', icon: 'server' },
      { kind: 'tab', id: 'remoteControl', labelKey: 'settings.tabs.remoteControl', icon: 'device-mobile', desktopOnly: true },
      { kind: 'tab', id: 'browser', labelKey: 'settings.tabs.browser', icon: 'browser', desktopOnly: true },
      { kind: 'tab', id: 'worktrees', labelKey: 'worktreeManage.tabLabel', icon: 'git-fork' },
      { kind: 'link', id: 'extensions', labelKey: 'settings.tabs.extensions', icon: 'layout-grid', externalIcon: 'external-link' },
      { kind: 'tab', id: 'shortcuts', labelKey: 'settings.tabs.shortcuts', icon: 'keyboard', desktopOnly: true },
    ],
  },
  {
    id: 'about',
    items: [
      { kind: 'tab', id: 'advanced', labelKey: 'settings.tabs.advanced', icon: 'info' },
      { kind: 'tab', id: 'lab', labelKey: 'settings.tabs.lab', icon: 'flask' },
      { kind: 'tab', id: 'archived', labelKey: 'settings.tabs.archived', icon: 'archive' },
    ],
  },
];

function isSettingsNavTab(item: SettingsNavItem): item is SettingsNavTab {
  return item.kind === 'tab';
}

function toSettingsTabDef({ id, labelKey, icon }: SettingsNavTab): SettingsTabDef {
  return { id, labelKey, icon };
}

export function visibleSettingsNavGroups(desktopBridge: boolean): SettingsNavGroup[] {
  return SETTINGS_NAV_GROUPS.map((group) => ({
    id: group.id,
    items: group.items.filter(
      (item) => item.kind === 'link' || desktopBridge || item.desktopOnly !== true,
    ),
  })).filter((group) => group.items.length > 0);
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = SETTINGS_NAV_GROUPS.flatMap((group) =>
  group.items.filter(isSettingsNavTab).map(toSettingsTabDef),
);

export function visibleSettingsTabs(desktopBridge: boolean): SettingsTabDef[] {
  return visibleSettingsNavGroups(desktopBridge).flatMap((group) =>
    group.items.filter(isSettingsNavTab).map(toSettingsTabDef),
  );
}
