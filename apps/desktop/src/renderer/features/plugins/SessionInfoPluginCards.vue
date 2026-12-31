<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { Icon, IconButton, Spinner } from '../../ui';
import {
  SESSION_CARD_MAX_HEIGHT,
  useUiPlugins,
  type PluginSessionCardHeaderActionItem,
  type PluginSessionCardTone,
  type UiPluginSessionCardEntry,
} from '../../client/plugins';
import PluginQuickActionsMenu from './PluginQuickActionsMenu.vue';

const STORAGE_PREFIX = 'kimi.pluginCardExpanded:';
const DEFAULT_FRAME_HEIGHT = 44;

const emit = defineEmits<{
  openSettings: [pluginId: string];
  manageAllPlugins: [];
}>();

const uiPlugins = useUiPlugins();
const { sessionCards, triggerSessionCardAction } = uiPlugins;
const expandedOverrides = reactive<Record<string, boolean>>({});
const pluginQuickMenuRef = ref<InstanceType<typeof PluginQuickActionsMenu> | null>(null);

function onCardContextMenu(event: MouseEvent, card: UiPluginSessionCardEntry): void {
  void pluginQuickMenuRef.value?.openContextMenu(event, {
    pluginId: card.pluginId,
    anchorKey: card.key,
  });
}

function onCardHeadKeydown(event: KeyboardEvent, card: UiPluginSessionCardEntry): void {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  event.stopPropagation();
  const anchor =
    event.target instanceof HTMLElement ? event.target : (event.currentTarget as HTMLElement | null);
  const rect = anchor?.getBoundingClientRect();
  void pluginQuickMenuRef.value?.openContextMenu(
    { clientX: rect?.left ?? 0, clientY: rect?.bottom ?? 0, currentTarget: anchor } as unknown as MouseEvent,
    { pluginId: card.pluginId, anchorKey: card.key },
  );
}

const visibleCards = computed<UiPluginSessionCardEntry[]>(() => sessionCards.value);

function readPersistedExpanded(key: string): boolean | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
  } catch {}
  return undefined;
}

function writePersistedExpanded(key: string, value: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${key}`, value ? 'true' : 'false');
  } catch {}
}

function isCardExpanded(card: UiPluginSessionCardEntry): boolean {
  const override = expandedOverrides[card.key];
  if (override !== undefined) return override;
  const persisted = readPersistedExpanded(card.key);
  if (persisted !== undefined) return persisted;
  if (card.collapsed === true) return false;
  if (card.collapsed === false) return true;
  return visibleCards.value.length === 1;
}

function toggleCard(card: UiPluginSessionCardEntry): void {
  const next = !isCardExpanded(card);
  expandedOverrides[card.key] = next;
  writePersistedExpanded(card.key, next);
  if (!next) {
    bindCardIframe(card.key, null);
    uiPlugins.teardownSessionCardFrame?.(card.key);
  } else {
    uiPlugins.ensureSessionCardFrame?.(card.key);
  }
}

watch(
  () =>
    visibleCards.value.map(
      (card) =>
        [
          card.key,
          isCardExpanded(card),
          card.needsPermissionApproval === true,
          card.frameSrc === undefined,
        ] as const,
    ),
  (entries, prevEntries) => {
    const activeExpandedKeys = new Set<string>();
    for (const [key, expanded, needsApproval] of entries) {
      if (expanded && !needsApproval) {
        activeExpandedKeys.add(key);
        uiPlugins.ensureSessionCardFrame?.(key);
      } else {
        bindCardIframe(key, null);
        uiPlugins.teardownSessionCardFrame?.(key);
      }
    }
    for (const [prevKey] of prevEntries ?? []) {
      if (!activeExpandedKeys.has(prevKey)) {
        bindCardIframe(prevKey, null);
        uiPlugins.teardownSessionCardFrame?.(prevKey);
      }
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  for (const card of visibleCards.value) {
    bindCardIframe(card.key, null);
    uiPlugins.teardownSessionCardFrame?.(card.key);
  }
});

function resolveCardFrameSrc(card: UiPluginSessionCardEntry): string | undefined {
  return card.resolvedUrl ?? card.frameSrc;
}

function effectiveFrameHeight(card: UiPluginSessionCardEntry): number {
  const reported = card.frameHeight;
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) {
    return Math.min(SESSION_CARD_MAX_HEIGHT, Math.ceil(reported));
  }
  return DEFAULT_FRAME_HEIGHT;
}

function bindCardIframe(cardKey: string, el: unknown): void {
  const nextWin = el instanceof HTMLIFrameElement ? el.contentWindow : null;
  uiPlugins.registerSessionCardIframeWindow?.(cardKey, nextWin);
}

function onCardFrameLoad(card: UiPluginSessionCardEntry, event: Event): void {
  const iframe = event.currentTarget instanceof HTMLIFrameElement ? event.currentTarget : null;
  bindCardIframe(card.key, iframe);
}

function headingSummary(card: UiPluginSessionCardEntry): string {
  return typeof card.summaryText === 'string' ? card.summaryText.trim() : '';
}

function effectiveSummaryTone(card: UiPluginSessionCardEntry): PluginSessionCardTone | undefined {
  return card.summaryTone;
}

function statusToneClass(tone: PluginSessionCardTone | undefined): string {
  if (tone === 'success') return 'is-success';
  if (tone === 'warning') return 'is-warning';
  if (tone === 'danger') return 'is-danger';
  if (tone === 'info') return 'is-info';
  return 'is-neutral';
}

function showStatusDot(card: UiPluginSessionCardEntry): boolean {
  const tone = effectiveSummaryTone(card);
  return tone === 'success' || tone === 'warning' || tone === 'danger' || tone === 'info';
}

function maskIconStyle(iconUrl: string): string {
  const safeUrl = iconUrl.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replace(/[\r\n]/g, '');
  const cssUrl = `url("${safeUrl}")`;
  return `--sipc-mask-image: ${cssUrl}; -webkit-mask-image: ${cssUrl}; mask-image: ${cssUrl};`;
}

function onHeaderActionClick(
  event: MouseEvent,
  card: UiPluginSessionCardEntry,
  action: PluginSessionCardHeaderActionItem,
): void {
  event.stopPropagation();
  if (action.disabled || action.loading) return event.preventDefault();
  void triggerSessionCardAction(card.pluginId, action.targetId);
}
</script>

<template>
  <div v-if="visibleCards.length > 0" class="sipc">
    <section
      v-for="card in visibleCards"
      :key="card.key"
      class="sipc-section"
      :class="{ 'is-collapsed': !isCardExpanded(card) }"
      :data-plugin-card="card.key"
    >
      <div
        class="sipc-head-row"
        :class="{ 'is-menu-open': pluginQuickMenuRef?.isOpenForKey(card.key) === true }"
        @click="toggleCard(card)"
        @contextmenu.prevent.stop="onCardContextMenu($event, card)"
        @keydown="onCardHeadKeydown($event, card)"
      >
        <button
          type="button"
          class="sipc-heading si-heading"
          :aria-expanded="isCardExpanded(card)"
          @click.stop="toggleCard(card)"
        >
          <span class="sipc-title" :title="card.title">{{ card.title }}</span>
          <span
            v-if="headingSummary(card) || showStatusDot(card)"
            class="sipc-inline-summary"
            :class="statusToneClass(effectiveSummaryTone(card))"
            :title="headingSummary(card)"
          >
            <span v-if="showStatusDot(card)" class="sipc-status-dot" aria-hidden="true" />
            <span v-if="headingSummary(card)" class="sipc-status-text">{{ headingSummary(card) }}</span>
          </span>
        </button>

        <div
          v-if="card.headerActions && card.headerActions.length > 0"
          class="sipc-head-actions"
          @click.stop
        >
          <IconButton
            v-for="action in card.headerActions"
            :key="action.id"
            class="sipc-head-action"
            size="xs"
            :disabled="action.disabled"
            :label="action.title"
            :tooltip="action.title"
            :aria-busy="action.loading || undefined"
            :aria-disabled="action.disabled || action.loading || undefined"
            :data-plugin-card-header-action="action.id"
            @click.stop="onHeaderActionClick($event, card, action)"
          >
            <Spinner v-if="action.loading" size="xs" :label="action.title" />
            <span
              v-else-if="action.iconUrl"
              class="sipc-head-action-mask"
              :style="maskIconStyle(action.iconUrl)"
              aria-hidden="true"
            />
            <Icon v-else-if="action.iconName" :name="action.iconName" size="sm" />
          </IconButton>
        </div>

        <Icon
          class="sipc-chevron"
          :class="{ collapsed: !isCardExpanded(card) }"
          name="chevron-down"
          size="sm"
        />
      </div>

      <div v-if="isCardExpanded(card)" class="sipc-body">
        <iframe
          v-if="!card.needsPermissionApproval && resolveCardFrameSrc(card)"
          :key="card.frameBootKey ?? card.key"
          :ref="(el) => bindCardIframe(card.key, el)"
          class="sipc-frame"
          :src="resolveCardFrameSrc(card)"
          :sandbox="card.iframeSandbox || 'allow-scripts'"
          :allow="card.iframeAllow || undefined"
          :style="{ height: `${effectiveFrameHeight(card)}px` }"
          :data-plugin-card-frame="card.key"
          @load="onCardFrameLoad(card, $event)"
        />
      </div>
    </section>
    <PluginQuickActionsMenu
      ref="pluginQuickMenuRef"
      @open-settings="emit('openSettings', $event)"
      @manage-all="emit('manageAllPlugins')"
    />
  </div>
</template>

<style scoped src="../../components/chat/session-info-heading.css"></style>
<style scoped>
.sipc {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: transparent;
}
.sipc-section {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  padding: var(--space-3) var(--space-4) var(--space-4);
  background: transparent;
}
.sipc-section.is-collapsed {
  padding-bottom: var(--space-3);
}
.sipc-section:not(:last-child)::after {
  content: "";
  position: absolute;
  inset-inline: var(--space-4);
  inset-block-end: 0;
  block-size: var(--p-hairline);
  background-color: var(--color-line);
  pointer-events: none;
}
.sipc-head-row { display: flex; align-items: center; gap: var(--space-2); min-width: 0; min-height: 32px; cursor: pointer; }
.sipc-heading { flex: 1; min-width: 0; min-height: 32px; border-radius: var(--radius-xs); font-family: var(--font-ui); font-size: var(--text-xs); font-weight: var(--weight-medium); }
.sipc-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-inline-summary {
  display: inline-flex;
  flex-shrink: 1;
  align-items: center;
  column-gap: var(--space-1-5);
  max-inline-size: 120px;
  min-inline-size: 0;
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}
.sipc-status-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-status-dot {
  inline-size: 6px;
  block-size: 6px;
  flex-shrink: 0;
  border-radius: var(--radius-full);
  background-color: currentColor;
}
.sipc-inline-summary.is-info {
  color: var(--color-text-muted);
}
.sipc-inline-summary.is-info .sipc-status-dot {
  background-color: var(--color-accent);
}
.sipc-inline-summary.is-success {
  color: var(--color-text-muted);
}
.sipc-inline-summary.is-success .sipc-status-dot {
  background-color: var(--color-success);
}
.sipc-inline-summary.is-warning {
  color: var(--color-text-muted);
}
.sipc-inline-summary.is-warning .sipc-status-dot {
  background-color: var(--color-warning);
}
.sipc-inline-summary.is-danger {
  color: var(--color-text-muted);
}
.sipc-inline-summary.is-danger .sipc-status-dot {
  background-color: var(--color-danger);
}
.sipc-head-actions { display: inline-flex; align-items: center; gap: var(--space-05); flex: none; }
.sipc-head-action-mask {
  display: inline-block;
  width: var(--p-ic-sm, 14px);
  height: var(--p-ic-sm, 14px);
  flex: none;
  background-color: currentColor;
  -webkit-mask: var(--sipc-mask-image) center / contain no-repeat;
  mask: var(--sipc-mask-image) center / contain no-repeat;
}
.sipc-chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}
.sipc-chevron.collapsed {
  transform: rotate(-90deg);
}
.sipc-body {
  margin-top: var(--space-1-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.sipc-frame {
  display: block;
  width: calc(100% + 16px);
  max-height: 260px;
  margin: 0 -8px;
  padding: 0;
  border: 0;
  background: transparent;
  overflow: hidden;
}
</style>
