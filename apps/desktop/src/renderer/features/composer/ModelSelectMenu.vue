<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel } from '../../core/api';
import type { ModelSelectMenuOption, ModelSelectMenuPayload } from '../../core/modelSelectMenu';
import { commitLevel, effectiveThinkingLevel, effortLabel, modelThinkingAvailability, providerDisplayName, segmentsFor } from '../../core/lib';
import { searchModelsForMenu } from '../../client/lib';
import { Icon, isImeKeyEvent, SIZE_PX, Tooltip } from '../../ui';
import ModelCapabilityInfo from './ModelCapabilityInfo.vue';
import ModelMenuOptionRow from './ModelMenuOptionRow.vue';
import ModelMenuScrollThumb from './ModelMenuScrollThumb.vue';
import { clearTextWidthCache, cssPx, measureTextWidth } from './measureTextWidth';
import './model-menu-caption.css';
import { highlightSearchText, modelRetirement, supportsThinkingSubmenu, trackRowElement, type ModelSelectMenuEmits } from './modelMenuShared';
import { useModelMenuScrollbar } from './useModelMenuScrollbar';
import {
  MODEL_MENU_FLYOUT_WIDTH,
  MODEL_MENU_MIN_WIDTH,
  MODEL_MENU_ROW_HEIGHT,
  SEARCH_MENU_MAX_ITEMS,
  clampModelMenuWidth,
  computeAnchoredFlyoutPosition,
} from './modelMenuLayout';

type SubmenuState =
  | { kind: 'provider'; triggerKey: string }
  | { kind: 'effort'; triggerKey: string }
  | { kind: 'search-effort'; triggerKey: string; model: AppModel };

interface NavRow {
  key: string;
  kind: 'model' | 'provider' | 'effort' | 'option';
  model?: AppModel;
  option?: ModelSelectMenuOption;
  disabled?: boolean;
  hasSubmenu: boolean;
}

const props = defineProps<{
  payload: ModelSelectMenuPayload;
  maxHeight: number;
  hostFrame?: { x: number; y: number; viewportWidth: number; viewportHeight: number };
}>();

const emit = defineEmits<ModelSelectMenuEmits>();

const { t, locale } = useI18n();

function isRetiring(model: AppModel): boolean {
  return modelRetirement(model, props.payload.models, locale.value) !== undefined;
}

const rootEl = ref<HTMLElement>();
const measureProbeEl = ref<HTMLElement>();
const fontMeasureTick = ref(0);
let fontAttrObserver: MutationObserver | undefined;
const searchInputEl = ref<HTMLInputElement>();
const flyoutEl = ref<HTMLElement>();
const mqmBodyEl = ref<HTMLElement | null>(null);
const providerScrollEl = ref<HTMLElement | null>(null);
const resultsScrollEl = ref<HTMLElement | null>(null);
const recentScrollEl = ref<HTMLElement | null>(null);
const subScrollEl = ref<HTMLElement | null>(null);
const rowElements = new Map<string, HTMLElement>();
const query = ref('');
const activeKey = ref('');
const submenu = ref<SubmenuState | null>(null);
const submenuIndex = ref(0);
const hoverModel = ref<{ key: string; model: AppModel } | null>(null);
const flyoutStyle = ref<Record<string, string>>({});
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let submenuTimer: ReturnType<typeof setTimeout> | undefined;

const searching = computed(() => query.value.trim().length > 0);
const tightViewport = computed(() => props.maxHeight < 300);
const mainScrollEl = computed(() =>
  searching.value ? resultsScrollEl.value : tightViewport.value ? mqmBodyEl.value : providerScrollEl.value,
);
const mainScrollbar = useModelMenuScrollbar(mainScrollEl);
const recentScrollbar = useModelMenuScrollbar(recentScrollEl);
const subScrollbar = useModelMenuScrollbar(subScrollEl);
const currentModel = computed(() => props.payload.models.find((model) => model.id === props.payload.currentModelId));
const currentAvailability = computed(() => modelThinkingAvailability(currentModel.value));
const currentSegments = computed(() => segmentsFor(currentModel.value));
const currentEffortValue = computed(() => effectiveThinkingLevel(currentModel.value, props.payload.currentEffort));
const effortExpandable = computed(
  () => currentAvailability.value !== 'unsupported' && currentSegments.value.length > 1,
);
const effortValueLabel = computed(() => {
  if (currentAvailability.value === 'unsupported') return t('status.thinkingUnsupported');
  return effortLabel(currentSegments.value.includes(currentEffortValue.value) ? currentEffortValue.value : currentSegments.value[0] ?? 'off');
});

function providerLabel(providerId: string): string {
  return props.payload.providers.find((provider) => provider.id === providerId)?.label ?? providerDisplayName(providerId, t);
}

const topOptions = computed(() => (props.payload.options ?? []).filter((option) => option.placement === 'top'));
const actionOptions = computed(() => (props.payload.options ?? []).filter((option) => option.placement === 'actions'));

function optionRow(option: ModelSelectMenuOption): NavRow {
  return { key: `option:${option.id}`, kind: 'option', option, disabled: option.disabled === true, hasSubmenu: false };
}

function optionRowBindings(option: ModelSelectMenuOption): Record<string, unknown> {
  const row = optionRow(option);
  return {
    class: ['mqm-row', { 'mqm-row--two-line': option.description !== undefined, 'is-active': activeKey.value === row.key, 'is-disabled': row.disabled }],
    role: option.selected === undefined ? 'menuitem' : 'menuitemradio',
    'aria-checked': option.selected,
    'aria-disabled': row.disabled,
    'data-row-key': row.key,
    onMouseenter: () => onRowEnter(row),
    onMouseleave: onRowLeave,
    onClick: () => onRowClick(row),
  };
}

const searchResults = computed(() =>
  searchModelsForMenu(props.payload.models, query.value, providerLabel).slice(0, SEARCH_MENU_MAX_ITEMS),
);

const menuWidth = computed(() => {
  void fontMeasureTick.value;
  const root = rootEl.value;
  const probe = measureProbeEl.value;
  const rowEl = probe?.querySelector<HTMLElement>('.mqm-row');
  const nameEl = probe?.querySelector<HTMLElement>('.mqm-name');
  const providerEl = probe?.querySelector<HTMLElement>('.mqm-provider');
  const actionValueEl = probe?.querySelector<HTMLElement>('.mqm-action-value');
  if (!root || !rowEl || !nameEl || !providerEl || !actionValueEl) return MODEL_MENU_MIN_WIDTH;

  const rootStyle = getComputedStyle(root);
  const rowStyle = getComputedStyle(rowEl);
  const nameStyle = getComputedStyle(nameEl);
  const providerStyle = getComputedStyle(providerEl);
  const gap = cssPx(rowStyle.columnGap);
  const chromeX =
    cssPx(rootStyle.paddingLeft) +
    cssPx(rootStyle.paddingRight) +
    cssPx(rootStyle.borderLeftWidth) +
    cssPx(rootStyle.borderRightWidth) +
    cssPx(rowStyle.paddingLeft) +
    cssPx(rowStyle.paddingRight);
  const trailingX = gap + SIZE_PX.sm;

  let maxRowWidth = 0;
  const seen = new Set<string>();
  const { models, recentModels, providerModels } = props.payload;
  for (const model of [...models, ...recentModels, ...providerModels]) {
    const modelName = model.displayName ?? model.model;
    const rowKey = `${model.provider}\0${modelName}`;
    if (seen.has(rowKey)) continue;
    seen.add(rowKey);
    const textWidth = Math.max(
      measureTextWidth(modelName, nameStyle),
      measureTextWidth(providerLabel(model.provider), providerStyle),
    );
    maxRowWidth = Math.max(maxRowWidth, textWidth + trailingX);
  }
  if (props.payload.providers.length > 0) {
    const actionValueStyle = getComputedStyle(actionValueEl);
    const actionWidth =
      measureTextWidth(t('status.switchProvider'), nameStyle) +
      gap +
      Math.min(cssPx(actionValueStyle.maxWidth), measureTextWidth(props.payload.activeProviderLabel, actionValueStyle)) +
      trailingX;
    maxRowWidth = Math.max(maxRowWidth, actionWidth);
  }

  const viewportWidth = props.hostFrame?.viewportWidth ?? (typeof window === 'undefined' ? undefined : window.innerWidth);
  return clampModelMenuWidth(maxRowWidth + chromeX, viewportWidth);
});

const navRows = computed<NavRow[]>(() => {
  if (searching.value) {
    return searchResults.value.map((entry) => ({
      key: `search:${entry.model.id}`,
      kind: 'model',
      model: entry.model,
      hasSubmenu: supportsThinkingSubmenu(entry.model),
    }));
  }
  const rows: NavRow[] = topOptions.value.map(optionRow);
  for (const model of props.payload.recentModels) {
    rows.push({ key: `recent:${model.id}`, kind: 'model', model, hasSubmenu: false });
  }
  for (const model of props.payload.providerModels) {
    rows.push({ key: `provider:${model.id}`, kind: 'model', model, hasSubmenu: false });
  }
  if (props.payload.providers.length > 0) {
    rows.push({ key: 'action:provider', kind: 'provider', hasSubmenu: true });
  }
  rows.push({
    key: 'action:effort',
    kind: 'effort',
    disabled: !effortExpandable.value,
    hasSubmenu: effortExpandable.value,
  });
  rows.push(...actionOptions.value.map(optionRow));
  return rows;
});

const activeSubmenuModel = computed(() => (submenu.value?.kind === 'search-effort' ? submenu.value.model : undefined));
const activeSubmenuSegments = computed(() => {
  if (submenu.value?.kind === 'effort') return currentSegments.value;
  if (submenu.value?.kind === 'search-effort') return segmentsFor(submenu.value.model);
  return [];
});
const submenuOptionsCount = computed(() => {
  if (submenu.value?.kind === 'provider') return props.payload.providers.length;
  return activeSubmenuSegments.value.length;
});
const thinkingDescription = computed(() => {
  if (submenu.value?.kind === 'effort') {
    const highlighted = activeSubmenuSegments.value[submenuIndex.value];
    if (highlighted !== undefined) {
      const cloud = props.payload.effortDescriptions?.[highlighted];
      if (cloud !== undefined) return cloud;
    }
  }
  return t('status.thinkingDesc');
});

function setRowElement(key: string): (el: unknown) => void {
  return trackRowElement(rowElements, key);
}

function clearHoverTimer(): void {
  if (hoverTimer !== undefined) clearTimeout(hoverTimer);
  hoverTimer = undefined;
}

function clearSubmenuTimer(): void {
  if (submenuTimer !== undefined) clearTimeout(submenuTimer);
  submenuTimer = undefined;
}

function hideHoverCard(): void {
  clearHoverTimer();
  hoverModel.value = null;
}

function scheduleHoverCard(key: string, model: AppModel): void {
  clearHoverTimer();
  hoverModel.value = null;
  hoverTimer = setTimeout(() => {
    if (submenu.value === null && activeKey.value === key) {
      hoverModel.value = { key, model };
    }
  }, 500);
}

function openSubmenu(next: SubmenuState): void {
  clearSubmenuTimer();
  hideHoverCard();
  const changed = submenu.value?.kind !== next.kind || submenu.value.triggerKey !== next.triggerKey;
  if (!changed) return;
  submenu.value = next;
  if (next.kind === 'effort') {
    const currentIndex = currentSegments.value.indexOf(currentEffortValue.value);
    submenuIndex.value = currentIndex >= 0 ? currentIndex : 0;
  } else if (next.kind === 'provider') {
    const currentIndex = props.payload.providers.findIndex((provider) => provider.id === props.payload.activeProvider);
    submenuIndex.value = currentIndex >= 0 ? currentIndex : 0;
  } else {
    submenuIndex.value = 0;
  }
}

function closeSubmenu(): void {
  clearSubmenuTimer();
  submenu.value = null;
}

function onRowEnter(row: NavRow): void {
  activeKey.value = row.key;
  clearSubmenuTimer();
  hideHoverCard();
  if (row.disabled) {
    closeSubmenu();
    return;
  }
  if (row.kind === 'provider') {
    submenuTimer = setTimeout(() => openSubmenu({ kind: 'provider', triggerKey: row.key }), 80);
    return;
  }
  if (row.kind === 'effort' && row.hasSubmenu) {
    submenuTimer = setTimeout(() => openSubmenu({ kind: 'effort', triggerKey: row.key }), 80);
    return;
  }
  if (row.model !== undefined && searching.value && row.hasSubmenu) {
    const model = row.model;
    submenuTimer = setTimeout(() => openSubmenu({ kind: 'search-effort', triggerKey: row.key, model }), 80);
    return;
  }
  closeSubmenu();
  if (row.model !== undefined) scheduleHoverCard(row.key, row.model);
}

function onRowLeave(): void {
  clearSubmenuTimer();
  hideHoverCard();
}

function onRowClick(row: NavRow): void {
  if (row.disabled) return;
  activeKey.value = row.key;
  hideHoverCard();
  if (row.kind === 'provider') {
    if (submenu.value?.kind === 'provider') closeSubmenu();
    else openSubmenu({ kind: 'provider', triggerKey: row.key });
    return;
  }
  if (row.kind === 'effort') {
    if (submenu.value?.kind === 'effort') closeSubmenu();
    else openSubmenu({ kind: 'effort', triggerKey: row.key });
    return;
  }
  if (row.option !== undefined) {
    emit('action', { type: 'select-option', optionId: row.option.id });
    return;
  }
  if (row.model === undefined) return;
  if (searching.value) {
    if (row.hasSubmenu) openSubmenu({ kind: 'search-effort', triggerKey: row.key, model: row.model });
    else selectSearchedModel(row.model);
    return;
  }
  emit('action', { type: 'select-model', modelId: row.model.id });
}

function chooseProvider(providerId: string): void {
  const index = props.payload.providers.findIndex((provider) => provider.id === providerId);
  if (index >= 0) submenuIndex.value = index;
  emit('action', { type: 'select-provider', providerId });
}

function selectSearchedModel(model: AppModel, effort?: string): void {
  closeSubmenu();
  hideHoverCard();
  query.value = '';
  void nextTick(() => {
    const providerKey = `provider:${model.id}`;
    const recentKey = `recent:${model.id}`;
    if (rowElements.has(providerKey)) {
      activeKey.value = providerKey;
      rowElements.get(providerKey)?.scrollIntoView({ block: 'nearest' });
    } else if (rowElements.has(recentKey)) {
      activeKey.value = recentKey;
    }
  });
  emit('action', { type: 'select-model', modelId: model.id, ...(effort === undefined ? {} : { effort }), fromSearch: true });
}

function chooseSubmenuEffort(segment: string): void {
  const current = submenu.value;
  if (current?.kind === 'search-effort') {
    selectSearchedModel(current.model, commitLevel(current.model, segment));
    return;
  }
  const index = activeSubmenuSegments.value.indexOf(segment);
  if (index >= 0) submenuIndex.value = index;
  emit('action', { type: 'select-effort', effort: segment });
}

function moveActive(delta: number): void {
  const rows = navRows.value.filter((row) => !row.disabled);
  if (rows.length === 0) return;
  hideHoverCard();
  const index = rows.findIndex((row) => row.key === activeKey.value);
  const nextIndex = index === -1 ? (delta > 0 ? 0 : rows.length - 1) : (index + delta + rows.length) % rows.length;
  const next = rows[nextIndex]!;
  activeKey.value = next.key;
  if (submenu.value !== null) {
    if (next.kind === 'provider') openSubmenu({ kind: 'provider', triggerKey: next.key });
    else if (next.kind === 'effort' && next.hasSubmenu) openSubmenu({ kind: 'effort', triggerKey: next.key });
    else if (next.model !== undefined && searching.value && next.hasSubmenu) {
      openSubmenu({ kind: 'search-effort', triggerKey: next.key, model: next.model });
    } else closeSubmenu();
  }
  void nextTick(() => {
    rowElements.get(next.key)?.scrollIntoView({ block: 'nearest' });
  });
}

function activateCurrentRow(): void {
  const row = navRows.value.find((candidate) => candidate.key === activeKey.value) ?? navRows.value.find((candidate) => !candidate.disabled);
  if (row !== undefined) onRowClick(row);
}

function onKeydown(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (submenu.value !== null) closeSubmenu();
    else emit('dismiss');
    return;
  }
  if (submenu.value !== null) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const count = submenuOptionsCount.value;
      if (count > 0) submenuIndex.value = (submenuIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      closeSubmenu();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const current = submenu.value;
      if (current.kind === 'provider') {
        const provider = props.payload.providers[submenuIndex.value];
        if (provider !== undefined) chooseProvider(provider.id);
      } else {
        const segment = activeSubmenuSegments.value[submenuIndex.value];
        if (segment !== undefined) chooseSubmenuEffort(segment);
      }
      return;
    }
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    moveActive(event.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (event.key === 'ArrowRight') {
    const row = navRows.value.find((candidate) => candidate.key === activeKey.value);
    if (row?.hasSubmenu && !row.disabled) {
      event.preventDefault();
      onRowClick(row);
    }
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    activateCurrentRow();
    return;
  }
  if (
    event.key.length === 1 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    document.activeElement !== searchInputEl.value
  ) {
    searchInputEl.value?.focus();
  }
}

function syncFlyoutPosition(): void {
  const triggerKey = submenu.value?.triggerKey ?? hoverModel.value?.key;
  const menu = rootEl.value;
  const flyout = flyoutEl.value;
  if (triggerKey === undefined || menu === undefined || flyout === undefined) return;
  const trigger = rowElements.get(triggerKey);
  if (trigger === undefined) return;
  const menuRect = menu.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const flyoutRect = flyout.getBoundingClientRect();
  const firstOption = submenu.value !== null ? flyout.querySelector<HTMLElement>('[data-first-option]') : null;
  const firstOptionOffset = firstOption?.offsetTop ?? 0;
  const frame = props.hostFrame;
  const position = computeAnchoredFlyoutPosition({
    menuLeft: frame?.x ?? menuRect.left,
    menuTop: frame?.y ?? menuRect.top,
    menuWidth: menuRect.width || MODEL_MENU_MIN_WIDTH,
    triggerTop: triggerRect.top - menuRect.top,
    triggerHeight: triggerRect.height || MODEL_MENU_ROW_HEIGHT,
    flyoutWidth: flyoutRect.width || MODEL_MENU_FLYOUT_WIDTH,
    flyoutHeight: flyoutRect.height,
    firstOptionOffset,
    viewportWidth: frame?.viewportWidth ?? window.innerWidth,
    viewportHeight: frame?.viewportHeight ?? window.innerHeight,
  });
  flyoutStyle.value = {
    top: `${Math.round(position.top * 100) / 100}px`,
    ...(position.side === 'right' ? { left: 'calc(100% + 4px)', right: 'auto' } : { right: 'calc(100% + 4px)', left: 'auto' }),
  };
}

watch([submenu, hoverModel], () => {
  flyoutStyle.value = { visibility: 'hidden' };
  void nextTick(syncFlyoutPosition);
});

watch(
  [() => props.hostFrame, () => props.payload.providerModels, () => props.payload.recentModels, () => props.maxHeight, searchResults],
  () => {
    if (submenu.value === null && hoverModel.value === null) return;
    syncFlyoutPosition();
  },
  { flush: 'post' },
);

watch(
  [rootEl, flyoutEl],
  ([menu, flyout], _, onCleanup) => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (submenu.value !== null || hoverModel.value !== null) syncFlyoutPosition();
    });
    if (menu) observer.observe(menu);
    if (flyout) observer.observe(flyout);
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' },
);

watch(query, () => {
  closeSubmenu();
  hideHoverCard();
  activeKey.value = navRows.value[0]?.key ?? '';
});

watch([() => props.payload.providerModels, searchResults, submenu, tightViewport], () => {
  void nextTick(() => {
    mainScrollbar.sync();
    recentScrollbar.sync();
    subScrollbar.sync();
  });
});

function onMainScroll(): void {
  hideHoverCard();
  mainScrollbar.onScroll();
}

function invalidateFontMetrics(): void {
  clearTextWidthCache();
  fontMeasureTick.value += 1;
}

onMounted(() => {
  const current = navRows.value.find(
    (row) => row.key === `provider:${props.payload.currentModelId}` || row.key === `recent:${props.payload.currentModelId}`,
  );
  activeKey.value = (current ?? navRows.value.find((row) => !row.disabled))?.key ?? '';
  fontMeasureTick.value += 1;
  void document.fonts?.ready.then(invalidateFontMetrics);
  document.fonts?.addEventListener('loadingdone', invalidateFontMetrics);
  if (typeof MutationObserver !== 'undefined') {
    fontAttrObserver = new MutationObserver(invalidateFontMetrics);
    fontAttrObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-font-scale', 'lang', 'style'],
    });
  }
});

onUnmounted(() => {
  clearHoverTimer();
  clearSubmenuTimer();
  document.fonts?.removeEventListener('loadingdone', invalidateFontMetrics);
  fontAttrObserver?.disconnect();
  fontAttrObserver = undefined;
});

defineExpose({
  el: rootEl,
  focusSearch: () => searchInputEl.value?.focus(),
});
</script>

<template>
  <div
    ref="rootEl"
    class="mqm"
    role="menu"
    aria-orientation="vertical"
    :style="{ width: `${menuWidth}px`, maxHeight: `${props.maxHeight}px` }"
    tabindex="-1"
    @keydown="onKeydown"
  >
    <div ref="measureProbeEl" class="mqm-measure" aria-hidden="true">
      <div class="mqm-row">
        <span class="mqm-name" />
        <span class="mqm-provider model-menu-caption" />
        <span class="mqm-action-value" />
      </div>
    </div>
    <template v-if="searching">
      <div v-if="searchResults.length > 0" class="mqm-label model-menu-caption">{{ t('status.searchResults') }}</div>
      <div
        ref="resultsScrollEl"
        class="mqm-scroll mqm-results-scroll"
        :style="{ maskImage: mainScrollbar.maskImage.value }"
        @scroll="onMainScroll"
        @mouseenter="mainScrollbar.onListMouseEnter"
        @mouseleave="mainScrollbar.onListMouseLeave"
      >
        <template v-if="searchResults.length > 0">
          <div
            v-for="entry in searchResults"
            :key="entry.model.id"
            :ref="setRowElement(`search:${entry.model.id}`)"
            class="mqm-row mqm-row--two-line"
            :class="{ 'is-active': activeKey === `search:${entry.model.id}` }"
            role="menuitem"
            :data-row-key="`search:${entry.model.id}`"
            @mouseenter="onRowEnter({ key: `search:${entry.model.id}`, kind: 'model', model: entry.model, hasSubmenu: supportsThinkingSubmenu(entry.model) })"
            @mouseleave="onRowLeave"
            @click="onRowClick({ key: `search:${entry.model.id}`, kind: 'model', model: entry.model, hasSubmenu: supportsThinkingSubmenu(entry.model) })"
          >
            <span class="mqm-two-line-text">
              <span class="mqm-name">
                <template v-for="(part, index) in highlightSearchText(entry.modelName, entry.modelRanges)" :key="index"><span v-if="part.matched" class="mqm-match">{{ part.text }}</span><template v-else>{{ part.text }}</template></template>
              </span>
              <span class="mqm-provider model-menu-caption">
                <template v-for="(part, index) in highlightSearchText(entry.providerName, entry.providerRanges)" :key="index"><span v-if="part.matched" class="mqm-match">{{ part.text }}</span><template v-else>{{ part.text }}</template></template>
              </span>
            </span>
            <span v-if="isRetiring(entry.model)" class="mqm-retiring">{{ t('model.retiringBadge') }}</span>
            <Icon v-if="supportsThinkingSubmenu(entry.model)" name="chevron-right" size="sm" class="mqm-trailing-icon" />
          </div>
        </template>
        <div v-else class="mqm-row mqm-empty" role="note">{{ t('status.noMatchingModels') }}</div>
      </div>
    </template>

    <div
      v-else
      ref="mqmBodyEl"
      class="mqm-body"
      :class="{ 'is-fluid': tightViewport }"
      :style="tightViewport ? { maskImage: mainScrollbar.maskImage.value } : undefined"
      @scroll="tightViewport ? onMainScroll() : undefined"
      @mouseenter="tightViewport ? mainScrollbar.onListMouseEnter() : undefined"
      @mouseleave="tightViewport ? mainScrollbar.onListMouseLeave() : undefined"
    >
      <template v-if="topOptions.length > 0">
        <div class="mqm-options">
          <ModelMenuOptionRow v-for="option in topOptions" :key="option.id" :ref="setRowElement(`option:${option.id}`)" :option="option" variant="menu" v-bind="optionRowBindings(option)" />
        </div>
        <div class="mqm-divider" />
      </template>

      <template v-if="props.payload.recentModels.length > 0">
        <div class="mqm-label model-menu-caption">{{ t('status.recentModels') }}</div>
        <div
          ref="recentScrollEl"
          class="mqm-scroll mqm-recent-scroll"
          :style="!tightViewport ? { maskImage: recentScrollbar.maskImage.value } : undefined"
          @scroll="recentScrollbar.onScroll"
          @mouseenter="recentScrollbar.onListMouseEnter"
          @mouseleave="recentScrollbar.onListMouseLeave"
        >
          <div
            v-for="model in props.payload.recentModels"
            :key="`recent:${model.id}`"
            :ref="setRowElement(`recent:${model.id}`)"
            class="mqm-row mqm-row--two-line"
            :class="{ 'is-active': activeKey === `recent:${model.id}` }"
            role="menuitemradio"
            :aria-checked="model.id === props.payload.currentModelId"
            :data-row-key="`recent:${model.id}`"
            @mouseenter="onRowEnter({ key: `recent:${model.id}`, kind: 'model', model, hasSubmenu: false })"
            @mouseleave="onRowLeave"
            @click="onRowClick({ key: `recent:${model.id}`, kind: 'model', model, hasSubmenu: false })"
          >
            <span class="mqm-two-line-text">
              <span class="mqm-name">{{ model.displayName ?? model.model }}</span>
              <span class="mqm-provider model-menu-caption">{{ providerLabel(model.provider) }}</span>
            </span>
            <span v-if="isRetiring(model)" class="mqm-retiring">{{ t('model.retiringBadge') }}</span>
            <Icon v-if="model.id === props.payload.currentModelId" name="check" size="sm" class="mqm-trailing-icon" />
          </div>
        </div>
        <div class="mqm-divider" />
      </template>

      <template v-if="props.payload.providerModels.length > 0 || props.payload.activeProvider">
        <div class="mqm-label model-menu-caption">
          <Tooltip :text="props.payload.activeProviderLabel">
            <span class="mqm-label-text">{{ props.payload.activeProviderLabel }}</span>
          </Tooltip>
        </div>
        <div
          ref="providerScrollEl"
          class="mqm-scroll mqm-provider-scroll"
          :style="!tightViewport ? { maskImage: mainScrollbar.maskImage.value } : undefined"
          @scroll="!tightViewport ? onMainScroll() : undefined"
          @mouseenter="!tightViewport ? mainScrollbar.onListMouseEnter() : undefined"
          @mouseleave="!tightViewport ? mainScrollbar.onListMouseLeave() : undefined"
        >
          <div
            v-for="model in props.payload.providerModels"
            :key="`provider:${model.id}`"
            :ref="setRowElement(`provider:${model.id}`)"
            class="mqm-row"
            :class="{ 'is-active': activeKey === `provider:${model.id}` }"
            role="menuitemradio"
            :aria-checked="model.id === props.payload.currentModelId"
            :data-row-key="`provider:${model.id}`"
            @mouseenter="onRowEnter({ key: `provider:${model.id}`, kind: 'model', model, hasSubmenu: false })"
            @mouseleave="onRowLeave"
            @click="onRowClick({ key: `provider:${model.id}`, kind: 'model', model, hasSubmenu: false })"
          >
            <span class="mqm-name">{{ model.displayName ?? model.model }}</span>
            <span v-if="isRetiring(model)" class="mqm-retiring">{{ t('model.retiringBadge') }}</span>
            <Icon v-if="model.id === props.payload.currentModelId" name="check" size="sm" class="mqm-trailing-icon" />
          </div>
        </div>
      </template>
    </div>

    <template v-if="!searching">
      <div class="mqm-divider" />

      <div class="mqm-actions">
        <div
          v-if="props.payload.providers.length > 0"
          :ref="setRowElement('action:provider')"
          class="mqm-row"
          :class="{ 'is-active': activeKey === 'action:provider' }"
          role="menuitem"
          aria-haspopup="menu"
          :aria-expanded="submenu?.kind === 'provider'"
          data-row-key="action:provider"
          @mouseenter="onRowEnter({ key: 'action:provider', kind: 'provider', hasSubmenu: true })"
          @mouseleave="onRowLeave"
          @click="onRowClick({ key: 'action:provider', kind: 'provider', hasSubmenu: true })"
        >
          <span class="mqm-action-label">{{ t('status.switchProvider') }}</span>
          <Tooltip :text="props.payload.activeProviderLabel">
            <span class="mqm-action-value">{{ props.payload.activeProviderLabel }}</span>
          </Tooltip>
          <Icon name="chevron-right" size="sm" class="mqm-trailing-icon" />
        </div>
        <div
          :ref="setRowElement('action:effort')"
          class="mqm-row"
          :class="{ 'is-active': activeKey === 'action:effort', 'is-disabled': !effortExpandable }"
          role="menuitem"
          :aria-haspopup="effortExpandable ? 'menu' : undefined"
          :aria-expanded="effortExpandable ? submenu?.kind === 'effort' : undefined"
          :aria-disabled="!effortExpandable"
          data-row-key="action:effort"
          @mouseenter="onRowEnter({ key: 'action:effort', kind: 'effort', disabled: !effortExpandable, hasSubmenu: effortExpandable })"
          @mouseleave="onRowLeave"
          @click="onRowClick({ key: 'action:effort', kind: 'effort', disabled: !effortExpandable, hasSubmenu: effortExpandable })"
        >
          <span class="mqm-action-label">{{ t('status.statusThinking') }}</span>
          <span class="mqm-action-value">{{ effortValueLabel }}</span>
          <Icon v-if="effortExpandable" name="chevron-right" size="sm" class="mqm-trailing-icon" />
        </div>
        <ModelMenuOptionRow v-for="option in actionOptions" :key="option.id" :ref="setRowElement(`option:${option.id}`)" :option="option" variant="menu" v-bind="optionRowBindings(option)" />
      </div>
    </template>

    <div class="mqm-divider" />

    <div class="mqm-search">
      <Icon name="search" size="md" class="mqm-search__icon" />
      <input
        ref="searchInputEl"
        v-model="query"
        class="mqm-search__input"
        type="text"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('status.searchModels')"
        :aria-label="t('status.searchModels')"
      />
    </div>

    <ModelMenuScrollThumb v-if="!searching && !tightViewport" :scrollbar="recentScrollbar" />
    <ModelMenuScrollThumb :scrollbar="mainScrollbar" />

    <div
      v-if="submenu !== null"
      ref="flyoutEl"
      class="mqm-flyout"
      role="menu"
      :style="flyoutStyle"
      @mouseenter="clearSubmenuTimer"
    >
      <template v-if="submenu.kind === 'provider'">
        <div class="mqm-label model-menu-caption">{{ t('status.providerLabel') }}</div>
        <div
          ref="subScrollEl"
          class="mqm-submenu-scroll"
          :style="{ maskImage: subScrollbar.maskImage.value }"
          @scroll="subScrollbar.onScroll"
          @mouseenter="subScrollbar.onListMouseEnter"
          @mouseleave="subScrollbar.onListMouseLeave"
        >
          <div
            v-for="(provider, index) in props.payload.providers"
            :key="provider.id"
            class="mqm-row"
            :class="{ 'is-active': submenuIndex === index }"
            role="menuitemradio"
            :aria-checked="provider.id === props.payload.activeProvider"
            :data-first-option="index === 0 ? '' : undefined"
            @mouseenter="submenuIndex = index"
            @click="chooseProvider(provider.id)"
          >
            <Tooltip :text="provider.label">
              <span class="mqm-solo-name">{{ provider.label }}</span>
            </Tooltip>
            <Icon v-if="provider.id === props.payload.activeProvider" name="check" size="sm" class="mqm-trailing-icon" />
          </div>
        </div>
      </template>

      <template v-else-if="submenu.kind === 'effort'">
        <div class="mqm-thinking-desc">{{ thinkingDescription }}</div>
        <div
          ref="subScrollEl"
          class="mqm-submenu-scroll"
          :style="{ maskImage: subScrollbar.maskImage.value }"
          @scroll="subScrollbar.onScroll"
          @mouseenter="subScrollbar.onListMouseEnter"
          @mouseleave="subScrollbar.onListMouseLeave"
        >
          <div
            v-for="(segment, index) in activeSubmenuSegments"
            :key="segment"
            class="mqm-row"
            :class="{ 'is-active': submenuIndex === index }"
            role="menuitemradio"
            :aria-checked="segment === currentEffortValue"
            :data-first-option="index === 0 ? '' : undefined"
            @mouseenter="submenuIndex = index"
            @click="chooseSubmenuEffort(segment)"
          >
            <span class="mqm-solo-name">{{ effortLabel(segment) }}</span>
            <Icon v-if="segment === currentEffortValue" name="check" size="sm" class="mqm-trailing-icon" />
          </div>
        </div>
      </template>

      <template v-else-if="activeSubmenuModel !== undefined">
        <div class="mqm-flyout-model-info">
          <ModelCapabilityInfo :model="activeSubmenuModel" :models="props.payload.models" :provider-name="providerLabel(activeSubmenuModel.provider)" />
        </div>
        <div class="mqm-divider" />
        <div class="mqm-label model-menu-caption">{{ t('status.statusThinking') }}</div>
        <div
          ref="subScrollEl"
          class="mqm-submenu-scroll"
          :style="{ maskImage: subScrollbar.maskImage.value }"
          @scroll="subScrollbar.onScroll"
          @mouseenter="subScrollbar.onListMouseEnter"
          @mouseleave="subScrollbar.onListMouseLeave"
        >
          <div
            v-for="(segment, index) in activeSubmenuSegments"
            :key="segment"
            class="mqm-row"
            :class="{ 'is-active': submenuIndex === index }"
            role="menuitemradio"
            :aria-checked="activeSubmenuModel.id === props.payload.currentModelId && segment === currentEffortValue"
            :data-first-option="index === 0 ? '' : undefined"
            @mouseenter="submenuIndex = index"
            @click="chooseSubmenuEffort(segment)"
          >
            <span class="mqm-solo-name">{{ effortLabel(segment) }}</span>
            <Icon
              v-if="activeSubmenuModel.id === props.payload.currentModelId && segment === currentEffortValue"
              name="check"
              size="sm"
              class="mqm-trailing-icon"
            />
          </div>
        </div>
      </template>

      <ModelMenuScrollThumb :scrollbar="subScrollbar" />
    </div>

    <div
      v-else-if="hoverModel !== null"
      ref="flyoutEl"
      class="mqm-flyout mqm-hover-card"
      role="tooltip"
      :style="flyoutStyle"
    >
      <ModelCapabilityInfo :model="hoverModel.model" :models="props.payload.models" :provider-name="providerLabel(hoverModel.model.provider)" />
    </div>
  </div>
</template>

<style scoped>
.mqm {
  --mqm-row-height: calc(28px + var(--ui-shift) * 2);
  --mqm-two-line-row-height: calc(46px + var(--ui-shift) * 4);
  --mqm-label-height: calc(24px + var(--ui-shift) * 2);
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(240px, calc(100vw - 16px));
  max-width: calc(100vw - 16px);
  padding: 4px;
  overflow: visible;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: 12px;
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  outline: none;
  box-sizing: border-box;
}
.mqm-measure {
  position: absolute;
  width: max-content;
  height: 0;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
}
.mqm-scroll {
  --overlay-scrollbar-track-inset: 2px;
  --overlay-scrollbar-thumb-min: 24px;
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
}
.mqm-scroll::-webkit-scrollbar,
.mqm-submenu-scroll::-webkit-scrollbar {
  display: none;
}
.mqm-body {
  flex: 0 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.mqm-body.is-fluid {
  overflow-y: auto;
  scrollbar-width: none;
}
.mqm-body.is-fluid::-webkit-scrollbar {
  display: none;
}
.mqm-body.is-fluid .mqm-scroll {
  flex: none;
  min-height: 0;
  max-height: none;
  overflow: visible;
}
.mqm-recent-scroll {
  flex: 0 1 auto;
}
.mqm-provider-scroll {
  flex: 0 1000 auto;
  min-height: var(--mqm-row-height);
  max-height: calc(var(--mqm-row-height) * 6);
}
.mqm-results-scroll {
  max-height: calc(var(--mqm-two-line-row-height) * 8);
}
.mqm-options,
.mqm-actions {
  flex: none;
}
.mqm-label {
  flex: none;
  display: flex;
  align-items: center;
  height: var(--mqm-label-height);
  padding: 0 8px;
  box-sizing: border-box;
}
.mqm-label-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mqm-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--mqm-row-height);
  padding: 0 8px;
  border-radius: 8px;
  font-size: var(--text-base);
  line-height: calc(20px + var(--ui-shift));
  white-space: nowrap;
  cursor: pointer;
  box-sizing: border-box;
  user-select: none;
}
.mqm-row--two-line {
  align-items: flex-start;
  height: var(--mqm-two-line-row-height);
  padding-top: calc(4px + var(--ui-shift));
  padding-bottom: calc(4px + var(--ui-shift));
}
.mqm-row--two-line .mqm-trailing-icon {
  margin-top: calc((calc(20px + var(--ui-shift)) - var(--p-ic-sm)) / 2);
}
.mqm-row--two-line .mqm-retiring {
  margin-top: calc((calc(20px + var(--ui-shift)) - calc(18px + var(--ui-shift))) / 2);
}
.mqm-two-line-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.mqm-row.is-active {
  background: var(--color-hover);
}
.mqm-row.is-disabled {
  cursor: default;
}
.mqm-row.is-disabled .mqm-action-label {
  color: var(--color-text-muted);
}
.mqm-empty {
  color: var(--color-text-faint);
  cursor: default;
}
.mqm-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
}
.mqm-provider {
  min-width: 0;
}
.mqm-solo-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
}
.mqm-action-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
}
.mqm-action-value {
  flex: 0 0 auto;
  max-width: 96px;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  text-overflow: ellipsis;
}
.mqm-trailing-icon {
  flex: none;
  color: var(--color-text-muted);
}
.mqm-retiring {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: calc(18px + var(--ui-shift));
}
.mqm-match {
  color: var(--color-accent);
}
.mqm-divider {
  flex: none;
  padding: 4px 8px;
}
.mqm-divider::after {
  content: '';
  display: block;
  width: 100%;
  height: var(--p-hairline);
  background: var(--color-line);
}
.mqm-search {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: var(--mqm-row-height);
  padding: 0 8px;
  box-sizing: border-box;
  font-size: var(--text-base);
  line-height: calc(20px + var(--ui-shift));
}
.mqm-search__icon {
  flex: none;
  color: var(--color-text-faint);
}
.mqm-search__input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
}
.mqm-search__input::placeholder {
  color: var(--color-text-faint);
}
.mqm-flyout {
  position: absolute;
  z-index: 2;
  display: flex;
  flex-direction: column;
  width: 200px;
  padding: 4px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: 12px;
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu);
  box-sizing: border-box;
}
.mqm-hover-card {
  padding: 12px;
  pointer-events: none;
}
.mqm-thinking-desc {
  padding: 6px 8px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: calc(18px + var(--ui-shift));
}
.mqm-flyout-model-info {
  padding: 8px;
}
.mqm-submenu-scroll {
  --overlay-scrollbar-track-inset: 2px;
  --overlay-scrollbar-thumb-min: 24px;
  max-height: calc(var(--mqm-row-height) * 8);
  overflow-y: auto;
  scrollbar-width: none;
}
</style>
