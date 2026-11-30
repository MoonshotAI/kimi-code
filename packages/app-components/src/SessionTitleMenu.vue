<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { applySessionEmoji, copyTextToClipboard, sessionLink, sessionLinksSupported, splitSessionEmoji } from '@moonshot-ai/app-core/lib';
import { Icon, Menu, useImeComposition } from '@moonshot-ai/app-ui';
import SessionActionsMenu from './SessionActionsMenu.vue';
import SessionEmojiPicker from './SessionEmojiPicker.vue';
import type { SessionMenuAction, SessionMenuCopyTarget } from './sessionMenu';

const props = withDefaults(
  defineProps<{
    sessionId: string;
    title: string;
    pinned?: boolean;
    unread?: boolean;
    stateTag?: 'open' | 'done';
  }>(),
  { pinned: false, unread: false, stateTag: 'open' },
);

const emit = defineEmits<{
  action: [action: Exclude<SessionMenuAction, 'rename' | 'emoji' | 'copyId' | 'copyLink'>];
  rename: [title: string];
  openChange: [open: boolean];
}>();

const { t } = useI18n();
const chipRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const pickerRef = ref<InstanceType<typeof SessionEmojiPicker> | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const menuOpen = ref(false);
const pickerOpen = ref(false);
const renaming = ref(false);
const renameValue = ref('');
const popStyle = ref<Record<string, string>>({});
const linkCopyable = sessionLinksSupported();
const copied = ref<SessionMenuCopyTarget | null>(null);
const copyFailed = ref<SessionMenuCopyTarget | null>(null);
const emojiSplit = computed(() => splitSessionEmoji(props.title));
const { handleCompositionStart, handleCompositionEnd, isComposingKeyEvent } = useImeComposition();
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let trackFrame = 0;

const open = computed(() => menuOpen.value || pickerOpen.value || renaming.value);
watch(open, (value) => emit('openChange', value));

function place(panel: HTMLElement | undefined): void {
  const chip = chipRef.value;
  if (chip === null) return;
  const r = chip.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return;
  const gap = 4;
  const margin = 8;
  const height = panel?.offsetHeight ?? 0;
  const width = panel?.offsetWidth ?? 0;
  const below = r.bottom + gap + height <= window.innerHeight - margin;
  const top = below ? r.bottom + gap : Math.max(margin, r.top - gap - height);
  const left = Math.max(margin, Math.min(r.left, window.innerWidth - width - margin));
  const next = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    transformOrigin: `left ${below ? 'top' : 'bottom'}`,
    '--menu-pop-shift': below ? '-2px' : '2px',
  };
  const prev = popStyle.value;
  if (Object.entries(next).some(([key, value]) => prev[key] !== value)) popStyle.value = next;
}

function currentPanel(): HTMLElement | undefined {
  return menuOpen.value ? menuRef.value?.el : pickerOpen.value ? pickerRef.value?.el : undefined;
}

function trackChip(): void {
  place(currentPanel());
  trackFrame = requestAnimationFrame(trackChip);
}

function onDocPointerDown(event: PointerEvent): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (chipRef.value?.contains(target)) return;
  if (menuRef.value?.el?.contains(target) || pickerRef.value?.el?.contains(target)) return;
  closePopups();
}

function onDocKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || pickerRef.value?.isComposingKeyEvent(event)) return;
  event.preventDefault();
  event.stopPropagation();
  closePopups();
}

function listen(on: boolean): void {
  document.removeEventListener('pointerdown', onDocPointerDown, true);
  window.removeEventListener('keydown', onDocKeydown, true);
  cancelAnimationFrame(trackFrame);
  if (!on) return;
  document.addEventListener('pointerdown', onDocPointerDown, true);
  window.addEventListener('keydown', onDocKeydown, true);
  trackFrame = requestAnimationFrame(trackChip);
}

watch(() => menuOpen.value || pickerOpen.value, listen);

function closePopups(): void {
  menuOpen.value = false;
  pickerOpen.value = false;
}

async function toggleMenu(): Promise<void> {
  if (menuOpen.value) {
    menuOpen.value = false;
    return;
  }
  pickerOpen.value = false;
  menuOpen.value = true;
  await nextTick();
  place(menuRef.value?.el);
}

async function openPicker(): Promise<void> {
  menuOpen.value = false;
  pickerOpen.value = true;
  await nextTick();
  place(pickerRef.value?.el);
}

async function startRename(): Promise<void> {
  closePopups();
  renameValue.value = props.title;
  renaming.value = true;
  await nextTick();
  inputRef.value?.focus();
  inputRef.value?.select();
}

function finishRename(): void {
  if (!renaming.value) return;
  renaming.value = false;
  const next = renameValue.value.trim();
  if (next !== '' && next !== props.title) emit('rename', next);
}

function onRenameKeydown(event: KeyboardEvent): void {
  if (isComposingKeyEvent(event)) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    finishRename();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    renaming.value = false;
  }
}

function applyEmoji(emoji: string | null): void {
  pickerOpen.value = false;
  if (emoji === emojiSplit.value.emoji) return;
  const next = applySessionEmoji(props.title, emoji);
  if (next && next !== props.title) emit('rename', next);
}

async function copy(target: SessionMenuCopyTarget): Promise<void> {
  const ok = await copyTextToClipboard(target === 'id' ? props.sessionId : sessionLink(props.sessionId));
  copied.value = ok ? target : null;
  copyFailed.value = ok ? null : target;
  if (copyTimer !== null) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = null;
    copyFailed.value = null;
    menuOpen.value = false;
  }, 1500);
}

function onAction(action: SessionMenuAction): void {
  switch (action) {
    case 'emoji': void openPicker(); return;
    case 'rename': void startRename(); return;
    case 'copyId': void copy('id'); return;
    case 'copyLink': void copy('link'); return;
    default:
      menuOpen.value = false;
      emit('action', action);
  }
}

onBeforeUnmount(() => {
  if (open.value) emit('openChange', false);
  listen(false);
  if (copyTimer !== null) clearTimeout(copyTimer);
});

defineExpose({ startRename });
</script>

<template>
  <input
    v-if="renaming"
    ref="inputRef"
    v-model="renameValue"
    class="stm-input"
    :aria-label="t('sidebar.rename')"
    @keydown="onRenameKeydown"
    @compositionstart="handleCompositionStart"
    @compositionend="handleCompositionEnd"
    @blur="finishRename"
    @pointerdown.stop
  />
  <button
    v-else
    ref="chipRef"
    type="button"
    class="stm-chip"
    :class="{ active: menuOpen || pickerOpen }"
    :aria-expanded="menuOpen"
    aria-haspopup="menu"
    @click="toggleMenu"
  >
    <Icon class="stm-icon" name="message" size="sm" />
    <span class="stm-title">{{ props.title }}</span>
    <Icon class="stm-chevron" name="chevron-down" size="sm" />
  </button>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu v-if="menuOpen" ref="menuRef" class="stm-menu" :style="popStyle" @click.stop @pointerdown.stop>
        <SessionActionsMenu
          :pinned="props.pinned"
          :unread="props.unread"
          :state-tag="props.stateTag"
          :copied="copied"
          :copy-failed="copyFailed"
          :link-copyable="linkCopyable"
          :show-unread="false"
          @action="onAction"
        />
      </Menu>
    </Transition>
    <Transition name="ui-menu-pop">
      <SessionEmojiPicker
        v-if="pickerOpen"
        ref="pickerRef"
        class="stm-menu"
        :style="popStyle"
        :current="emojiSplit.emoji"
        :removable="emojiSplit.rest.length > 0"
        @click.stop
        @pointerdown.stop
        @pick="applyEmoji"
      />
    </Transition>
  </Teleport>
</template>

<style scoped>
.stm-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
  max-width: 100%;
  height: 28px;
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm, 13px);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.stm-chip:hover,
.stm-chip.active {
  background: var(--color-hover, var(--panel2));
}
.stm-chip:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.stm-icon,
.stm-chevron {
  flex: none;
  color: var(--color-text-faint);
}
.stm-title {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.stm-input {
  min-width: 0;
  flex: 1;
  height: 28px;
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid var(--color-accent);
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm, 13px);
  outline: none;
}
.stm-menu {
  position: fixed;
  top: 0;
  left: 0;
  z-index: var(--z-dropdown);
}
</style>
