<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Favicon, Icon } from '@moonshot-ai/app-ui';
import { ICONS, type IconName } from '@moonshot-ai/app-ui/icons';
import { panelApiKey, panelRegistry, type PanelLauncherType } from '@moonshot-ai/app-client/panel';
import type { PanelTab } from '@moonshot-ai/app-client/composables';
import { useUiPlugins, type UiPluginPanelEntry } from '@moonshot-ai/app-client/plugins';
import type { PanelLauncherItem } from '../../lib/panelLauncher';

const props = withDefaults(defineProps<{
  tabs: PanelTab[];
  available: PanelLauncherItem[];
  browserOnly?: boolean;
}>(), {
  browserOnly: false,
});

const emit = defineEmits<{
  activate: [id: string];
  open: [type: PanelLauncherType];
  showTabs: [];
}>();

const { t } = useI18n();
const panelApi = inject(panelApiKey, undefined);
const { panels: pluginPanels } = useUiPlugins();
const visibleTabs = computed(() => props.tabs.slice(0, 5));
const availableItems = computed(() => props.available.filter(item =>
  props.browserOnly ? item.type === 'browser' : item.type !== 'diff' && item.type !== 'inspector',
));
const availablePluginPanels = computed(() => (props.browserOnly ? [] : pluginPanels.value));
const failedIcons = ref<Record<string, string>>({});

function resolvePluginIcon(raw: string | undefined, iconName?: IconName): IconName {
  if (iconName && iconName in ICONS && Object.hasOwn(ICONS, iconName)) return iconName;
  if (raw && raw in ICONS && Object.hasOwn(ICONS, raw)) return raw as IconName;
  return 'plugin';
}

function resolveOpenedTabIcon(tab: PanelTab): IconName {
  const presIcon = tab.presentation?.icon;
  if (presIcon && presIcon in ICONS && Object.hasOwn(ICONS, presIcon)) {
    return presIcon as IconName;
  }
  return panelRegistry[tab.type].icon as IconName;
}

function hasValidIconUrl(key: string, iconUrl: string | undefined): iconUrl is string {
  return Boolean(iconUrl && failedIcons.value[key] !== iconUrl);
}

function markIconFailed(key: string, iconUrl: string | undefined): void {
  if (!iconUrl) return;
  failedIcons.value = {
    ...failedIcons.value,
    [key]: iconUrl,
  };
}

function openPlugin(entry: UiPluginPanelEntry): void {
  panelApi?.openPluginPanel?.({
    pluginId: entry.pluginId,
    panelId: entry.id,
    title: entry.title,
    icon: entry.icon,
    iconUrl: entry.iconUrl,
    expandable: entry.expandable,
  });
}
</script>

<template>
  <div class="sit">
    <section v-if="tabs.length > 0" class="sit-section">
      <div class="sit-label">{{ t('header.sessionInfoOpenedTabs') }}</div>
      <button
        v-for="tab in visibleTabs"
        :key="tab.id"
        type="button"
        class="sit-link sit-opened"
        @click="emit('activate', tab.id)"
      >
        <Favicon
          v-if="hasValidIconUrl(`tab:${tab.id}`, tab.presentation?.favicon)"
          class="sit-custom-icon"
          :src="tab.presentation!.favicon!"
          draggable="false"
          @error="markIconFailed(`tab:${tab.id}`, tab.presentation?.favicon)"
        />
        <Icon v-else :name="resolveOpenedTabIcon(tab)" size="md" />
        <span class="sit-name">{{ tab.presentation?.title ?? tab.title }}</span>
      </button>
      <button
        v-if="tabs.length > 5"
        type="button"
        class="sit-link sit-more"
        @click="emit('showTabs')"
      >
        <span class="sit-name">{{ t('header.sessionInfoMore', { count: `${tabs.length}+` }) }}</span>
      </button>
    </section>

    <section v-if="availableItems.length > 0 || availablePluginPanels.length > 0" class="sit-section">
      <div class="sit-label">{{ t('header.sessionInfoAvailableTabs') }}</div>
      <button
        v-for="item in availableItems"
        :key="item.type"
        type="button"
        class="sit-link sit-available"
        :disabled="item.disabled"
        @click="emit('open', item.type)"
      >
        <Icon :name="item.icon" size="md" />
        <span class="sit-name">{{ item.label }}</span>
      </button>
      <button
        v-for="pluginPanel in availablePluginPanels"
        :key="`plugin:${pluginPanel.key}`"
        type="button"
        class="sit-link sit-available"
        :data-plugin-panel-open="pluginPanel.key"
        @click="openPlugin(pluginPanel)"
      >
        <Favicon
          v-if="hasValidIconUrl(`avail:${pluginPanel.key}`, pluginPanel.iconUrl)"
          class="sit-custom-icon"
          :src="pluginPanel.iconUrl"
          draggable="false"
          @error="markIconFailed(`avail:${pluginPanel.key}`, pluginPanel.iconUrl)"
        />
        <Icon v-else :name="resolvePluginIcon(pluginPanel.icon, pluginPanel.iconName)" size="md" />
        <span class="sit-name">{{ pluginPanel.title }}</span>
      </button>
    </section>
  </div>
</template>

<style scoped>
.sit { min-width: 0; }
.sit-section { position: relative; display: grid; gap: 0; padding: var(--space-3) var(--space-4) var(--space-4); }
.sit-section + .sit-section::before { content: ""; position: absolute; top: 0; right: var(--space-4); left: var(--space-4); height: var(--p-hairline); background: var(--color-line); }
.sit-label { min-height: 32px; display: flex; align-items: center; gap: var(--space-2); color: var(--color-text); font-size: var(--text-xs); font-weight: var(--weight-regular); }
.sit-link {
  width: calc(100% + var(--space-4));
  min-width: 0;
  min-height: 28px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-05) calc(-1 * var(--space-2));
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  text-align: left;
  font-size: var(--text-xs);
  cursor: pointer;
}
.sit-link:hover:not(:disabled) { background: var(--color-hover); }
.sit-link:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.sit-link:disabled { color: var(--color-text-faint); cursor: default; }
.sit-link > .kw-icon { flex: none; color: var(--color-text-faint); }
.sit-custom-icon { width: var(--p-ic-md); height: var(--p-ic-md); flex: none; object-fit: contain; border-radius: 3px; }
.sit-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sit-more { color: var(--color-text-faint); font-size: var(--text-xs); }
</style>
