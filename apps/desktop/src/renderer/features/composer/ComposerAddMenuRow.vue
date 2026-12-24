<script lang="ts">
import type { IconName } from '../../ui/icons/icons';

export type AddMenuItemId = 'files' | 'screenshot' | 'slash' | 'mention' | 'goal' | 'plan' | 'swarm' | 'tower' | 'plugin-dev';

export interface AddMenuItem {
  id: AddMenuItemId;
  icon: IconName;
  nameKey: string;
  descKey?: string;
}
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, Kbd } from '../../ui';
import ComposerScreenshotShortcut from './ComposerScreenshotShortcut.vue';

defineProps<{
  item: AddMenuItem;
  keepFocus: boolean;
  canConfigureShortcut: boolean;
  shortcutKeys?: string[];
  shortcutUnavailable?: boolean;
  shortcutFailureReason?: 'channel-disabled' | 'conflicted' | 'invalid';
}>();
const emit = defineEmits<{ pick: []; configureShortcut: [] }>();

const { t } = useI18n();
</script>

<template>
  <div class="am-entry">
    <button
      type="button"
      class="am-row"
      role="menuitem"
      @mousedown="keepFocus && $event.preventDefault()"
      @click="emit('pick')"
    >
      <span class="am-icon"><Icon :name="item.icon" size="sm" /></span>
      <span class="am-name">{{ t(item.nameKey) }}</span>
      <span v-if="item.descKey" class="am-desc">{{ t(item.descKey) }}</span>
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

.add-menu {
  --menu-pop-shift: 2px;
}
</style>
