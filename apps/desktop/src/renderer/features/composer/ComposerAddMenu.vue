<script lang="ts">
export type AddMenuItemId = 'files' | 'screenshot' | 'slash' | 'mention' | 'goal' | 'plan' | 'swarm' | 'tower' | 'plugin-dev';
</script>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, toRef, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { useIsMobile } from '../../client/composables';
import { configStore } from '../../client/stores';
import { Icon, Kbd, trackMenuSurface } from '../../ui';
import type { IconName } from '../../ui/icons/icons';
import BottomSheet from '../dialogs/BottomSheet.vue';
import ComposerScreenshotShortcut from './ComposerScreenshotShortcut.vue';

const props = defineProps<{
  open: boolean;
  hasUpload: boolean;
  canCaptureScreenshot: boolean;
  canConfigureShortcut: boolean;
  shortcutKeys?: string[];
  shortcutUnavailable?: boolean;
  shortcutFailureReason?: 'channel-disabled' | 'conflicted' | 'invalid';
}>();
const emit = defineEmits<{
  pick: [id: AddMenuItemId];
  close: [];
  dismiss: [];
  configureShortcut: [];
}>();

const { t } = useI18n();
const isMobile = useIsMobile();
const { experimentalFlags } = storeToRefs(configStore());
const open = toRef(props, 'open');
const addMenuRef = ref<HTMLElement | null>(null);
const addSheetRef = ref<HTMLElement | null>(null);
const addScrollRef = ref<HTMLElement | null>(null);
const addThumb = ref<{ top: number; height: number } | null>(null);
let addScrollObserver: ResizeObserver | null = null;

trackMenuSurface(open, addMenuRef);

const addItems = computed(() => {
  const items: { id: AddMenuItemId; icon: IconName; nameKey: string; descKey?: string }[] = [];
  if (props.hasUpload) {
    items.push({ id: 'files', icon: 'attachment', nameKey: 'composer.addFiles', descKey: 'composer.addFilesDesc' });
  }
  if (props.canCaptureScreenshot) {
    items.push({ id: 'screenshot', icon: 'screenshot', nameKey: 'composer.addScreenshot', descKey: 'composer.addScreenshotDesc' });
  }
  if (isMobile.value) {
    items.push({ id: 'slash', icon: 'terminal', nameKey: 'composer.addSlash', descKey: 'composer.addSlashDesc' });
    items.push({ id: 'mention', icon: 'at', nameKey: 'composer.addMention', descKey: 'composer.addMentionDesc' });
  }
  items.push({ id: 'goal', icon: 'target', nameKey: 'status.goalLabel', descKey: 'composer.addGoalDesc' });
  items.push({ id: 'plan', icon: 'file-edit', nameKey: 'status.planLabel', descKey: 'composer.addPlanDesc' });
  items.push({ id: 'swarm', icon: 'sparkles', nameKey: 'status.swarmLabel', descKey: 'composer.addSwarmDesc' });
  if (experimentalFlags.value['tower'] === true) {
    items.push({ id: 'tower', icon: 'tower', nameKey: 'status.towerLabel', descKey: 'composer.addTowerDesc' });
  }
  if (experimentalFlags.value['ui_plugins'] === true) {
    items.push({ id: 'plugin-dev', icon: 'plugin', nameKey: 'status.pluginDevLabel', descKey: 'composer.addPluginDevDesc' });
  }
  return items;
});

function updateAddScrollState(): void {
  const el = addScrollRef.value;
  if (!el) return;
  const { scrollTop, scrollHeight, clientHeight } = el;
  if (scrollHeight <= clientHeight + 1) {
    addThumb.value = null;
    return;
  }
  const menuStyle = getComputedStyle(el);
  const inset =
    parseFloat(menuStyle.getPropertyValue('--menu-scrollbar-track-inset')) || 0;
  const minThumb =
    parseFloat(menuStyle.getPropertyValue('--menu-scrollbar-thumb-min')) || 24;
  const track = clientHeight - inset * 2;
  const height = Math.max(minThumb, (clientHeight / scrollHeight) * track);
  const maxScroll = scrollHeight - clientHeight;
  const top = el.offsetTop + inset + (scrollTop / maxScroll) * (track - height);
  addThumb.value = { top, height };
}

function onAddMenuScroll(): void {
  updateAddScrollState();
}

function onAddMenuKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('dismiss');
    return;
  }
  if (e.key === 'Tab') {
    emit('close');
    return;
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const root = isMobile.value ? addSheetRef.value : addMenuRef.value;
  const items = Array.from(root?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
  items[next]?.focus();
}

watch(open, async (open) => {
  addScrollObserver?.disconnect();
  addScrollObserver = null;
  addThumb.value = null;
  if (!open) return;
  await nextTick();
  const root = isMobile.value ? addSheetRef.value : addMenuRef.value;
  root?.querySelector<HTMLElement>('.am-row')?.focus();
  updateAddScrollState();
  if (typeof ResizeObserver === 'function' && addScrollRef.value) {
    addScrollObserver = new ResizeObserver(updateAddScrollState);
    addScrollObserver.observe(addScrollRef.value);
  }
});
onUnmounted(() => {
  addScrollObserver?.disconnect();
  addScrollObserver = null;
});

defineExpose({ el: addMenuRef });
</script>

<template>
  <Transition name="ui-menu-pop">
    <div v-if="open && !isMobile" ref="addMenuRef" class="add-menu" @click.stop @keydown="onAddMenuKeydown">
      <div ref="addScrollRef" class="am-scroll" role="menu" @scroll="onAddMenuScroll">
        <div v-for="item in addItems" :key="item.id" class="am-entry">
          <button
            type="button"
            class="am-row"
            role="menuitem"
            @mousedown.prevent
            @click="emit('pick', item.id)"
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
      </div>
      <div v-if="addThumb" class="scroll-thumb" :style="{ top: `${addThumb.top}px`, height: `${addThumb.height}px` }" />
    </div>
  </Transition>
  <Teleport to="body">
    <BottomSheet
      :model-value="isMobile && open"
      :restore-focus-on-close="false"
      @update:model-value="emit('close')"
    >
      <div ref="addSheetRef" class="msheet-add" role="menu" @keydown="onAddMenuKeydown">
        <div v-for="item in addItems" :key="item.id" class="am-entry">
          <button
            type="button"
            class="am-row"
            role="menuitem"
            @click="emit('pick', item.id)"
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
      </div>
    </BottomSheet>
  </Teleport>
</template>

<style scoped>
.add-menu {
  position: absolute;
  bottom: calc(100% + var(--space-2));
  left: 0;
  right: 0;
  z-index: var(--z-dropdown);
  background: var(--color-menu-bg-frost);
  -webkit-backdrop-filter: var(--p-menu-backdrop);
  backdrop-filter: var(--p-menu-backdrop);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
  padding: var(--space-1-5) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--menu-rows-seam);
  font-family: var(--font-ui);
  transform-origin: bottom left;
}
.am-scroll {
  max-height: var(--p-add-menu-h);
  margin: 0 calc(-1 * var(--menu-row-hug));
  padding: 0 var(--menu-row-hug);
  overflow-y: auto;
  scrollbar-width: none;
  display: flex;
  flex-direction: column;
  gap: var(--menu-rows-seam);
}
.am-scroll::-webkit-scrollbar { display: none; }
.scroll-thumb {
  position: absolute;
  right: var(--menu-scrollbar-edge);
  width: var(--menu-scrollbar-width);
  border-radius: var(--radius-full);
  background: var(--color-menu-scrollbar);
  transition: background var(--duration-base) var(--ease-out);
  pointer-events: none;
  z-index: var(--z-raised);
}
.add-menu:hover .scroll-thumb {
  background: var(--color-menu-scrollbar-hover);
}
.msheet-add {
  display: flex;
  flex-direction: column;
  gap: var(--menu-rows-seam);
  padding: 0 var(--menu-row-hug);
  font-family: var(--font-ui);
}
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
