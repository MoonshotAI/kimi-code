<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Favicon, Icon, Kbd, MenuItem } from '@moonshot-ai/app-ui';
import { ICONS, type IconName } from '@moonshot-ai/app-ui/icons';
import type { PanelLauncherType } from '@moonshot-ai/app-client/panel';
import { useIsMobile } from '@moonshot-ai/app-client/composables';
import { useUiPlugins, type UiPluginPanelEntry } from '@moonshot-ai/app-client/plugins';
import { panelLauncherItems } from '../../lib/panelLauncher';

const props = defineProps<{
  canOpenDiff: boolean;
  canOpenFiles: boolean;
  canOpenTerm: boolean;
  canOpenBrowser: boolean;
  canOpenBtw: boolean;
}>();

const emit = defineEmits<{
  open: [type: PanelLauncherType];
  openPlugin: [entry: UiPluginPanelEntry];
}>();

const { t } = useI18n();
const isMobile = useIsMobile();
const { panels: pluginPanels } = useUiPlugins();
const failedIconUrls = ref<Record<string, string>>({});

function resolvePluginIcon(raw: string | undefined, iconName?: IconName): IconName {
  if (iconName && iconName in ICONS && Object.hasOwn(ICONS, iconName)) return iconName;
  if (raw && raw in ICONS && Object.hasOwn(ICONS, raw)) return raw as IconName;
  return 'plugin';
}

function hasValidIconUrl(key: string, iconUrl: string | undefined): iconUrl is string {
  return Boolean(iconUrl && failedIconUrls.value[key] !== iconUrl);
}

function markIconUrlFailed(key: string, iconUrl: string | undefined): void {
  if (!iconUrl) return;
  failedIconUrls.value = {
    ...failedIconUrls.value,
    [key]: iconUrl,
  };
}

const items = computed(() =>
  panelLauncherItems(
    {
      diff: props.canOpenDiff,
      files: props.canOpenFiles,
      browser: props.canOpenBrowser,
      term: props.canOpenTerm,
      btw: props.canOpenBtw,
    },
    t,
  ),
);
</script>

<template>
  <div class="pl" role="group" :aria-label="t('panel.launcherAria')">
    <MenuItem
      v-for="item in items"
      :key="item.type"
      role="button"
      :size="isMobile ? 'lg' : 'md'"
      :disabled="item.disabled"
      @click="emit('open', item.type)"
    >
      <Favicon
        v-if="hasValidIconUrl(`item:${item.type}`, item.iconUrl)"
        class="pl-custom-icon"
        :src="item.iconUrl"
        draggable="false"
        @error="markIconUrlFailed(`item:${item.type}`, item.iconUrl)"
      />
      <Icon v-else :name="item.icon" size="sm" />
      {{ item.label }}
      <Kbd v-if="item.keys.length > 0" class="pl-kbd" :keys="item.keys" />
    </MenuItem>
    <MenuItem
      v-for="entry in pluginPanels"
      :key="`plugin:${entry.key}`"
      role="button"
      :size="isMobile ? 'lg' : 'md'"
      @click="emit('openPlugin', entry)"
    >
      <Favicon
        v-if="hasValidIconUrl(`plugin:${entry.key}`, entry.iconUrl)"
        class="pl-custom-icon"
        :src="entry.iconUrl"
        draggable="false"
        @error="markIconUrlFailed(`plugin:${entry.key}`, entry.iconUrl)"
      />
      <Icon v-else :name="resolvePluginIcon(entry.icon, entry.iconName)" size="sm" />
      {{ entry.title }}
    </MenuItem>
  </div>
</template>

<style scoped>
.pl {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: var(--space-3);
  height: 100%;
  box-sizing: border-box;
  width: min(var(--panel-launcher-w), 100%);
  margin-inline: auto;
  padding: var(--space-2) 0;
}
.pl-custom-icon {
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
  flex: none;
  object-fit: contain;
  border-radius: 3px;
}
.pl-kbd {
  margin-left: auto;
}
</style>
