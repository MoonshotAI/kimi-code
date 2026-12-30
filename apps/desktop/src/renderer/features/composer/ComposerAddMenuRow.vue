<script lang="ts">
import type { IconName } from '../../ui/icons/icons';

export type AddMenuItemId =
  | 'files'
  | 'screenshot'
  | 'slash'
  | 'mention'
  | 'goal'
  | 'plan'
  | 'swarm'
  | 'tower'
  | 'plugin-dev'
  | `plugin-mode:${string}`;

export interface AddMenuItem {
  id: AddMenuItemId;
  icon: IconName;
  iconDataUri?: string;
  pluginIcon?: IconName;
  pluginIconDataUri?: string;
  pluginDisplayName?: string;
  nameKey?: string;
  nameText?: string;
  descKey?: string;
  descText?: string;
  active?: boolean;
}
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, Kbd, Tooltip, useFailedIconUrls } from '../../ui';
import ComposerScreenshotShortcut from './ComposerScreenshotShortcut.vue';

defineProps<{
  item: AddMenuItem;
  keepFocus: boolean;
  pick: () => void;
  canConfigureShortcut: boolean;
  shortcutKeys?: string[];
  shortcutUnavailable?: boolean;
  shortcutFailureReason?: 'channel-disabled' | 'conflicted' | 'invalid';
}>();
const emit = defineEmits<{ configureShortcut: [] }>();

const { t } = useI18n();
const { hasValidIconUrl, markIconUrlFailed } = useFailedIconUrls();
</script>

<template>
  <div class="am-entry">
    <button
      type="button"
      class="am-row"
      role="menuitem"
      @mousedown="keepFocus && $event.preventDefault()"
      @click="pick()"
    >
      <span class="am-icon">
        <img
          v-if="hasValidIconUrl(`lead:${item.id}`, item.iconDataUri)"
          :src="item.iconDataUri"
          alt=""
          class="am-icon-img"
          @error="markIconUrlFailed(`lead:${item.id}`, item.iconDataUri)"
        />
        <Icon v-else :name="item.icon" size="sm" />
      </span>
      <span class="am-name">{{ item.nameText ?? (item.nameKey ? t(item.nameKey) : '') }}</span>
      <span v-if="item.descText || item.descKey" class="am-desc">{{ item.descText ?? (item.descKey ? t(item.descKey) : '') }}</span>
      <span v-if="item.pluginIcon || item.pluginIconDataUri || item.active" class="am-tail">
        <Tooltip v-if="item.pluginIcon || item.pluginIconDataUri" :text="item.pluginDisplayName ?? null">
          <span
            class="am-plugin-icon"
            :title="item.pluginDisplayName"
            data-plugin-brand-icon
          >
            <img
              v-if="hasValidIconUrl(`brand:${item.id}`, item.pluginIconDataUri)"
              :src="item.pluginIconDataUri"
              alt=""
              class="am-plugin-icon-img"
              @error="markIconUrlFailed(`brand:${item.id}`, item.pluginIconDataUri)"
            />
            <Icon v-else :name="item.pluginIcon ?? 'plugin'" size="sm" />
          </span>
        </Tooltip>
        <span v-if="item.active" class="am-check"><Icon name="check" size="sm" /></span>
      </span>
    </button>
    <ComposerScreenshotShortcut
      v-if="item.id === 'screenshot' && canConfigureShortcut"
      class="am-shortcut"
      :keys="shortcutKeys ?? []"
      :unavailable="shortcutUnavailable"
      :failure-reason="shortcutFailureReason"
      @configure="emit('configureShortcut')"
    />
    <Kbd v-else-if="item.id === 'screenshot' && shortcutKeys?.length" class="am-shortcut" :keys="shortcutKeys" />
  </div>
</template>

<style scoped>
.am-entry {
  display: flex;
  align-items: center;
  margin: 0 calc(-1 * var(--menu-row-hug));
  border-radius: var(--radius-menu-row);
  transition: background var(--duration-base) var(--ease-out);
}
.am-entry:hover:not(:has(.am-shortcut button:hover)) { background: var(--color-hover); }
.am-row {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: var(--menu-row-gap-icon);
  padding: var(--menu-row-padding-block) var(--menu-row-padding-inline);
  border: none;
  border-radius: var(--radius-menu-row);
  background: none;
  cursor: pointer;
  font-size: var(--text-base);
  color: var(--color-text);
  text-align: left;
  transition: background var(--duration-base) var(--ease-out);
}
.am-row:focus-visible { background: var(--color-selected); outline: none; }
@media (hover: none) {
  .am-row {
    padding-top: var(--menu-row-touch-padding-block);
    padding-bottom: var(--menu-row-touch-padding-block);
  }
}
.am-entry:hover:not(:has(.am-shortcut button:hover)) .am-icon,
.am-row:focus-visible .am-icon { color: var(--color-text); }
.am-icon {
  flex: none;
  width: var(--p-ic-sm);
  display: flex;
  justify-content: center;
  color: var(--color-text-muted);
  transition: color var(--duration-base) var(--ease-out);
}
.am-icon-img {
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
  object-fit: contain;
  display: block;
}
.am-tail {
  flex: none;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
}
.am-plugin-icon {
  flex: none;
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-muted);
  opacity: 0.85;
}
.am-plugin-icon-img {
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
  border-radius: 3px;
  object-fit: contain;
  display: block;
}
.am-check {
  flex: none;
  color: var(--color-accent);
  display: inline-flex;
  align-items: center;
}
.am-name {
  flex: none;
  font-weight: var(--weight-medium);
}
.am-desc {
  min-width: 0;
  margin-left: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.am-shortcut {
  flex: none;
  margin-right: var(--menu-row-padding-inline);
  color: var(--color-text-muted);
}
</style>
