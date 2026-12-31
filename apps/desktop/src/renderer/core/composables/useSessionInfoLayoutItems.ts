import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useUiPlugins } from '../../client/plugins';
import { useSessionInfoItemLayout } from './useSessionInfoItemLayout';
import { sessionInfoCardKeyFromItem } from '../lib/sessionInfoLayout';
import type { IconName } from '../../ui/icons/icons';

export const SESSION_INFO_MENU_TOGGLE_ID = 'sidebar:toggle';
export const SESSION_INFO_MENU_CUSTOMIZE_ID = 'customize-layout';
const SESSION_INFO_SECTION_PREFIX = 'section:';

export interface SessionInfoSectionRow {
  key: string;
  label: string;
  shown: boolean;
}

export interface SessionInfoMenuItem {
  kind?: 'item' | 'separator';
  id: string;
  icon?: IconName;
  label?: string;
  selected?: boolean;
  description?: string;
}

export const SESSION_INFO_MENU_INLINE_MAX_ITEMS = 7;

const BUILTIN_SECTION_ICONS: Readonly<Record<string, IconName>> = {
  folders: 'folder',
  context: 'layers',
  'opened-tabs': 'list',
  'available-tabs': 'layout-grid',
};

export function sessionInfoSectionIcon(key: string): IconName {
  if (sessionInfoCardKeyFromItem(key) !== undefined) return 'plugin';
  return BUILTIN_SECTION_ICONS[key] ?? 'list';
}

export function sessionInfoSectionMenuId(key: string): string {
  return `${SESSION_INFO_SECTION_PREFIX}${key}`;
}

export function sessionInfoSectionKeyFromMenuId(id: string): string | undefined {
  if (!id.startsWith(SESSION_INFO_SECTION_PREFIX)) return undefined;
  const key = id.slice(SESSION_INFO_SECTION_PREFIX.length);
  return key.length > 0 ? key : undefined;
}

export function buildSessionInfoMenuItems(input: {
  t: (key: string, plural?: number) => string;
  visible: boolean;
  rows: readonly SessionInfoSectionRow[];
}): SessionInfoMenuItem[] {
  const { t, visible, rows } = input;
  // Keep the menu short (sidebar toggle + sections + Customize): with two or more plugin cards
  // it would exceed the inline budget, so only built-in sections stay inline and cards live in the dialog.
  const foldCards = rows.length + 2 > SESSION_INFO_MENU_INLINE_MAX_ITEMS;
  const inlineRows = foldCards
    ? rows.filter(row => sessionInfoCardKeyFromItem(row.key) === undefined)
    : rows;
  const foldedCards = rows.length - inlineRows.length;
  return [
    {
      id: SESSION_INFO_MENU_TOGGLE_ID,
      icon: 'session-info',
      label: t('header.showSessionInfo'),
      selected: visible,
    },
    { kind: 'separator', id: 'sep-sections' },
    ...inlineRows.map((row) => ({
      id: sessionInfoSectionMenuId(row.key),
      icon: sessionInfoSectionIcon(row.key),
      label: row.label,
      selected: row.shown,
    })),
    { kind: 'separator', id: 'sep-customize' },
    {
      id: SESSION_INFO_MENU_CUSTOMIZE_ID,
      icon: 'sliders',
      label: t('header.customizeSessionInfo'),
      ...(foldedCards > 0
        ? { description: t('header.sessionInfoLayoutMenuMoreCards', foldedCards) }
        : {}),
    },
  ];
}

export function useSessionInfoLayoutItems() {
  const { t } = useI18n();
  const { sessionCards } = useUiPlugins();
  const itemLayout = useSessionInfoItemLayout();
  const cardKeys = computed(() => sessionCards.value.map(card => card.key));
  const orderedKeys = itemLayout.orderedKeys(cardKeys);
  const cardTitleByKey = computed(() => new Map(sessionCards.value.map(card => [card.key, card.title])));

  function rowLabel(key: string): string {
    if (key === 'folders') return t('header.sessionInfoFolders');
    if (key === 'context') return t('inspector.title');
    if (key === 'opened-tabs') return t('header.sessionInfoOpenedTabs');
    if (key === 'available-tabs') return t('header.sessionInfoAvailableTabs');
    const cardKey = sessionInfoCardKeyFromItem(key) ?? key;
    return cardTitleByKey.value.get(cardKey) ?? cardKey;
  }

  const rows = computed<SessionInfoSectionRow[]>(() =>
    orderedKeys.value.map(key => ({
      key,
      label: rowLabel(key),
      shown: !itemLayout.isItemHidden(key),
    })),
  );

  function setShown(key: string, shown: boolean): void {
    itemLayout.setItemHidden(key, !shown);
  }

  function toggleShown(key: string): void {
    setShown(key, itemLayout.isItemHidden(key));
  }

  return {
    itemLayout,
    cardKeys,
    orderedKeys,
    rows,
    rowLabel,
    setShown,
    toggleShown,
  };
}
