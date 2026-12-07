<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  Icon,
  IconButton,
  Select,
  Textarea,
  Tooltip,
  useImeComposition,
} from '@moonshot-ai/app-ui';
import type { AppConfig, SecondaryModelConfigPatch } from '@moonshot-ai/app-core/api';
import {
  arrangeProviderModels,
  buildSecondaryModelConfig,
  defaultThinkingLevelFor,
  effortLabel,
  modelThinkingAvailability,
  normalizeSecondaryModelDescription,
  providerDisplayName,
  readSecondaryModelSelection,
  segmentsFor,
  toSecondaryModelConfigPatch,
  type ModelThinkingInfo,
  type SecondaryModelSelectionItem,
} from '@moonshot-ai/app-core/lib';
import { useConfirmDialog, type ConfirmOptions } from '@moonshot-ai/app-client/composables';
import { hostsStore, modelsStore } from '@moonshot-ai/app-client/stores';
import SecondaryModelPicker, { type SecondaryModelGroup } from './SecondaryModelPicker.vue';

const props = defineProps<{
  config?: AppConfig['secondaryModel'];
  groups: SecondaryModelGroup[];
  modelInfoById: Record<string, ModelThinkingInfo>;
}>();

const emit = defineEmits<{
  update: [patch: SecondaryModelConfigPatch | null];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const { handleCompositionStart, handleCompositionEnd, isComposingKeyEvent } = useImeComposition();
const providerCatalog = modelsStore();
const hosts = hostsStore();

const followMain = ref(true);
const allProviders = ref<string[]>([]);
const items = ref<SecondaryModelSelectionItem[]>([]);
const rule = ref('');

const editingDescAlias = ref<string | null>(null);
const descDraft = ref('');
let descEditOriginal = '';
const sectionRef = ref<HTMLElement | null>(null);
const pickerRef = ref<InstanceType<typeof SecondaryModelPicker> | null>(null);
const modelListRef = ref<HTMLElement | null>(null);
const listCanScrollUp = ref(false);
const listCanScrollDown = ref(false);

const ruleEditing = ref(false);
const ruleDraft = ref('');
let ruleEditOriginal = '';
const ruleExpanded = ref(false);
const ruleClamped = ref(false);
const ruleTextareaRef = ref<InstanceType<typeof Textarea> | null>(null);
const ruleSavedTextRef = ref<HTMLElement | null>(null);

const descTruncated = ref<Record<string, boolean>>({});

let lastEmitted: { value: AppConfig['secondaryModel']; sig: string } | null = null;
let lastConfigSig: string | null = null;
let ruleResizeObserver: ResizeObserver | undefined;
let listResizeObserver: ResizeObserver | undefined;

const optionById = computed(() => {
  const map: Record<string, { label: string; provider: string }> = {};
  for (const group of props.groups) {
    for (const option of group.options) {
      map[option.id] = { label: option.label, provider: group.provider };
    }
  }
  return map;
});

const selectedAliases = computed(() => items.value.map((item) => item.alias));
const followOnly = computed(
  () => followMain.value && items.value.length === 0 && allProviders.value.length === 0,
);
const hasInvalidEmptyPool = computed(
  () => !followMain.value && items.value.length === 0 && allProviders.value.length > 0,
);

const candidateCount = computed(() => items.value.length + (followMain.value ? 1 : 0));

const ruleApplicable = computed(() => candidateCount.value >= 2);

function emptyProvidersSummary(): string {
  if (allProviders.value.length === 1) {
    return t('settings.secondaryModelEmptyProviderSummary', {
      provider: providerDisplayName(allProviders.value[0]!, t, providerCatalog.providers),
    });
  }
  return t('settings.secondaryModelEmptyProvidersSummary', { count: allProviders.value.length });
}

const summaryText = computed(() => {
  if (items.value.length === 0 && allProviders.value.length > 0) {
    const emptySummary = emptyProvidersSummary();
    return followMain.value
      ? `${t('settings.secondaryModelFollowMain')} · ${emptySummary}`
      : emptySummary;
  }
  if (followMain.value && items.value.length === 0) return t('settings.secondaryModelFollowMain');
  if (candidateCount.value === 1) return optionLabel(items.value[0]!.alias);
  return t('settings.secondaryModelSelectedCount', { count: candidateCount.value });
});

const candidatesHint = computed(() => {
  if (followMain.value && items.value.length === 0) return t('settings.secondaryModelHintFollowOnly');
  if (candidateCount.value === 0) return t('settings.secondaryModelHintEmptyProvider');
  if (!followMain.value && items.value.length === 1 && allProviders.value.length === 0) {
    return t('settings.secondaryModelHintFixedSingle', { model: optionLabel(items.value[0]!.alias) });
  }
  return t('settings.secondaryModelHintMulti');
});

function isKnownModel(alias: string): boolean {
  return alias in optionById.value;
}

function optionLabel(alias: string): string {
  return optionById.value[alias]?.label ?? alias;
}

function optionProvider(alias: string): string {
  const provider = optionById.value[alias]?.provider;
  return provider ? providerDisplayName(provider, t, providerCatalog.providers) : '';
}

function supportsThinking(alias: string): boolean {
  return modelThinkingAvailability(props.modelInfoById[alias]) !== 'unsupported';
}

function effectiveEffort(alias: string): string {
  const item = items.value.find((entry) => entry.alias === alias);
  if (item?.effort) return item.effort;
  return defaultThinkingLevelFor(props.modelInfoById[alias]);
}

function effortOptionsFor(alias: string): Array<{ value: string; label: string }> {
  const segments = [...segmentsFor(props.modelInfoById[alias])];
  const current = effectiveEffort(alias);
  const values = current && !segments.includes(current) ? [current, ...segments] : segments;
  return values.map((value) => ({ value, label: effortLabel(value) }));
}

function signatureOf(value: AppConfig['secondaryModel']): string {
  return JSON.stringify(value ?? null);
}

function emitConfig(next: AppConfig['secondaryModel']): void {
  const base = lastEmitted === null ? props.config : lastEmitted.value;
  const sig = signatureOf(next);
  if (sig === signatureOf(base)) return;
  const patch = toSecondaryModelConfigPatch(base, next);
  lastEmitted = { value: next, sig };
  emit('update', patch);
}

function emitSelection(): void {
  if (!ruleApplicable.value) {
    if (ruleEditing.value) {
      const draft = ruleDraft.value.trim();
      if (draft.length > 0) rule.value = draft;
      ruleEditing.value = false;
    }
    ruleExpanded.value = false;
  }
  emitConfig(
    buildSecondaryModelConfig({
      followMain: followMain.value,
      allProviders: allProviders.value,
      items: items.value,
      rule: rule.value,
    }),
  );
  void nextTick(() => {
    measureListScroll();
    measureRuleClamp();
  });
}

function syncFromConfig(next: AppConfig['secondaryModel']): void {
  const nextSig = signatureOf(next);
  if (lastEmitted !== null) {
    if (nextSig !== lastEmitted.sig) {
      if (allProviders.value.length > 0) {
        items.value = arrangeProviderModels(items.value, props.groups, allProviders.value);
      }
      return;
    }
    lastEmitted = null;
    lastConfigSig = nextSig;
    if (allProviders.value.length > 0) {
      items.value = arrangeProviderModels(items.value, props.groups, allProviders.value);
    }
    return;
  }

  const configChanged = lastConfigSig !== nextSig;
  lastConfigSig = nextSig;
  if (!configChanged && !next) {
    return;
  }

  const selection = readSecondaryModelSelection(next, props.groups);
  followMain.value = selection.followMain;
  allProviders.value = selection.allProviders;
  items.value = selection.items;
  rule.value = selection.rule;

  if (editingDescAlias.value !== null) {
    const current = items.value.find((item) => item.alias === editingDescAlias.value);
    if (!current || current.description !== descEditOriginal) editingDescAlias.value = null;
  }
  if (ruleEditing.value && selection.rule !== ruleEditOriginal) ruleEditing.value = false;
  ruleExpanded.value = false;
  void nextTick(() => {
    measureListScroll();
    measureRuleClamp();
  });
}

watch([() => props.config, () => props.groups], () => syncFromConfig(props.config), {
  immediate: true,
  deep: true,
});

function hasDirtyInlineDraft(): boolean {
  const descDirty =
    editingDescAlias.value !== null &&
    normalizeSecondaryModelDescription(descDraft.value) !== descEditOriginal;
  const ruleDirty = ruleEditing.value && ruleDraft.value.trim() !== ruleEditOriginal;
  return descDirty || ruleDirty;
}

function discardDrafts(): void {
  editingDescAlias.value = null;
  ruleEditing.value = false;
}

async function confirmDiscard(): Promise<boolean> {
  if (!hasDirtyInlineDraft()) return true;
  pickerRef.value?.close();
  const confirmed = await confirm({
    title: t('settings.secondaryModelDiscardTitle'),
    message: t('settings.secondaryModelDiscardMessage'),
    confirmLabel: t('settings.secondaryModelDiscardConfirm'),
    cancelLabel: t('common.cancel'),
    variant: 'danger',
  });
  if (confirmed) discardDrafts();
  return confirmed;
}

defineExpose({ confirmDiscard, discardDrafts });

async function confirmDanger(options: ConfirmOptions): Promise<boolean> {
  const reopen = pickerRef.value?.close() ?? false;
  const confirmed = await confirm({
    ...options,
    cancelLabel: t('common.cancel'),
    variant: 'danger',
  });
  if (!confirmed && reopen) pickerRef.value?.open();
  return confirmed;
}

function onToggleFollow(): void {
  if (followOnly.value) return;
  followMain.value = !followMain.value;
  emitSelection();
}

async function onToggleProvider(provider: string): Promise<void> {
  const group = props.groups.find((entry) => entry.provider === provider);
  if (allProviders.value.includes(provider)) {
    const remainingProviders = allProviders.value.filter((id) => id !== provider);
    const groupIds = new Set(group?.options.map((option) => option.id) ?? []);
    const remainingItems = items.value.filter((item) => !groupIds.has(item.alias));
    if (!followMain.value && remainingItems.length === 0 && remainingProviders.length === 0) {
      await confirmAndResetPool();
      return;
    }
    if (hasGroupDescription(groupIds)) {
      const confirmed = await confirmDanger({
        title: t('settings.secondaryModelClearProviderTitle', {
          provider: providerDisplayName(provider, t, providerCatalog.providers),
        }),
        message: t('settings.secondaryModelClearProviderMessage'),
        confirmLabel: t('settings.secondaryModelRemove'),
      });
      if (!confirmed) return;
    }
    if (editingDescAlias.value !== null && groupIds.has(editingDescAlias.value)) {
      editingDescAlias.value = null;
    }
    allProviders.value = remainingProviders;
    items.value = remainingItems;
  } else {
    allProviders.value = [...allProviders.value, provider];
    items.value = arrangeProviderModels(items.value, props.groups, allProviders.value);
  }
  emitSelection();
}

function onToggleModel(alias: string): void {
  if (selectedAliases.value.includes(alias)) {
    void removeModel(alias);
    return;
  }
  items.value = [...items.value, { alias, description: '', effort: '' }];
  emitSelection();
}

function hasModelDescription(alias: string): boolean {
  const item = items.value.find((entry) => entry.alias === alias);
  return (
    (item !== undefined && item.description.trim().length > 0) ||
    (editingDescAlias.value === alias &&
      normalizeSecondaryModelDescription(descDraft.value).length > 0)
  );
}

function hasGroupDescription(groupIds: ReadonlySet<string>): boolean {
  return items.value.some((item) => groupIds.has(item.alias) && hasModelDescription(item.alias));
}

function hasUnsavedOrSavedMetadata(): boolean {
  return (
    items.value.some((item) => item.description.trim().length > 0) ||
    rule.value.trim().length > 0 ||
    (editingDescAlias.value !== null && normalizeSecondaryModelDescription(descDraft.value).length > 0) ||
    (ruleEditing.value && ruleDraft.value.trim().length > 0)
  );
}

async function confirmAndResetPool(): Promise<void> {
  if (hasUnsavedOrSavedMetadata()) {
    const confirmed = await confirmDanger({
      title: t('settings.secondaryModelClearPoolTitle'),
      message: t('settings.secondaryModelClearPoolMessage'),
      confirmLabel: t('settings.secondaryModelClearPoolConfirm'),
    });
    if (!confirmed) return;
  }
  discardDrafts();
  ruleExpanded.value = false;
  followMain.value = true;
  allProviders.value = [];
  items.value = [];
  rule.value = '';
  emitConfig(null);
}

async function removeModel(alias: string): Promise<void> {
  if (items.value.find((item) => item.alias === alias)?.providerLocked === true) {
    await releaseProviderModel(alias);
    return;
  }
  if (
    !followMain.value &&
    allProviders.value.length === 0 &&
    items.value.length === 1 &&
    items.value[0]!.alias === alias
  ) {
    await confirmAndResetPool();
    return;
  }
  if (hasModelDescription(alias)) {
    const confirmed = await confirmDanger({
      title: t('settings.secondaryModelRemoveModelTitle', { model: optionLabel(alias) }),
      message: t('settings.secondaryModelRemoveModelMessage'),
      confirmLabel: t('settings.secondaryModelRemove'),
    });
    if (!confirmed) return;
  }
  if (editingDescAlias.value === alias) editingDescAlias.value = null;
  items.value = items.value.filter((item) => item.alias !== alias);
  emitSelection();
}

async function releaseProviderModel(alias: string): Promise<void> {
  const group = props.groups.find(
    (entry) =>
      allProviders.value.includes(entry.provider) &&
      entry.options.some((option) => option.id === alias),
  );
  if (!group) return;
  if (group.options.length === 1) {
    await onToggleProvider(group.provider);
    return;
  }
  const confirmed = await confirmDanger({
    title: t('settings.secondaryModelReleaseProviderTitle', {
      provider: providerDisplayName(group.provider, t, providerCatalog.providers),
    }),
    message: hasModelDescription(alias)
      ? t('settings.secondaryModelReleaseProviderDescMessage', {
          model: optionLabel(alias),
          count: group.options.length - 1,
        })
      : t('settings.secondaryModelReleaseProviderMessage', {
          model: optionLabel(alias),
          count: group.options.length - 1,
        }),
    confirmLabel: t('settings.secondaryModelRemove'),
  });
  if (!confirmed) return;
  const remainingProviders = allProviders.value.filter((id) => id !== group.provider);
  const groupIds = new Set(group.options.map((option) => option.id));
  if (editingDescAlias.value === alias) editingDescAlias.value = null;
  allProviders.value = remainingProviders;
  items.value = arrangeProviderModels(
    items.value
      .filter((item) => item.alias !== alias)
      .map((item) => (groupIds.has(item.alias) ? { ...item, providerLocked: false } : item)),
    props.groups,
    allProviders.value,
  );
  emitSelection();
}

function onEffortChange(alias: string, effort: string): void {
  if (effectiveEffort(alias) === effort) return;
  const nextEffort = effort === defaultThinkingLevelFor(props.modelInfoById[alias]) ? '' : effort;
  items.value = items.value.map((item) =>
    item.alias === alias ? { ...item, effort: nextEffort } : item,
  );
  emitSelection();
}

function startEditDesc(alias: string): void {
  const item = items.value.find((entry) => entry.alias === alias);
  if (!item || editingDescAlias.value === alias) return;
  saveDesc();
  saveRule();
  editingDescAlias.value = alias;
  descEditOriginal = item.description;
  descDraft.value = item.description;
  void nextTick(() => {
    const el = sectionRef.value?.querySelector<HTMLTextAreaElement>('.sm-model-row.is-editing .sm-desc-ta');
    el?.closest('.sm-model-row')?.scrollIntoView({ block: 'nearest' });
    el?.focus();
  });
}

function cancelEditDesc(): void {
  editingDescAlias.value = null;
}

function onDescKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || isComposingKeyEvent(event)) return;
  event.preventDefault();
  saveDesc();
}

function shouldSkipBlurSave(event: FocusEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (target && document.activeElement === target && !document.hasFocus()) return true;
  const next = event.relatedTarget as HTMLElement | null;
  return Boolean(next?.closest('[data-sm-skip-blur-save]'));
}

function onDescBlur(event: FocusEvent): void {
  if (shouldSkipBlurSave(event)) return;
  saveDesc();
}

function saveDesc(): void {
  const alias = editingDescAlias.value;
  if (alias === null) return;
  const description = normalizeSecondaryModelDescription(descDraft.value);
  editingDescAlias.value = null;
  const current = items.value.find((item) => item.alias === alias);
  if (!current || current.description === description) return;
  items.value = items.value.map((item) => (item.alias === alias ? { ...item, description } : item));
  emitSelection();
}

function onDescPointerEnter(alias: string, event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement;
  const item = items.value.find((entry) => entry.alias === alias);
  const truncated = Boolean(item?.description) && el.scrollWidth > el.clientWidth + 1;
  if (!truncated && !(alias in descTruncated.value)) return;
  descTruncated.value = { ...descTruncated.value, [alias]: truncated };
}

function openRuleEditor(draft: string): void {
  if (!ruleApplicable.value) return;
  saveDesc();
  ruleEditOriginal = rule.value;
  ruleDraft.value = draft;
  ruleEditing.value = true;
  void nextTick(() => ruleTextareaRef.value?.el?.focus());
}

function cancelRuleEdit(): void {
  ruleEditing.value = false;
}

function onRuleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isComposingKeyEvent(event)) {
    event.preventDefault();
    saveRule();
  }
}

function onRuleBlur(event: FocusEvent): void {
  if (shouldSkipBlurSave(event)) return;
  saveRule();
}

async function clearRule(): Promise<void> {
  const confirmed = await confirmDanger({
    title: t('settings.secondaryModelClearRuleTitle'),
    message: t('settings.secondaryModelClearRuleMessage'),
    confirmLabel: t('settings.secondaryModelRuleClear'),
  });
  if (!confirmed) return;
  ruleExpanded.value = false;
  rule.value = '';
  emitSelection();
}

function saveRule(): void {
  if (!ruleEditing.value) return;
  const nextRule = ruleDraft.value.trim();
  ruleEditing.value = false;
  ruleExpanded.value = false;
  if (nextRule === rule.value) return;
  rule.value = nextRule;
  emitSelection();
  void nextTick(measureRuleClamp);
}

function toggleRuleExpanded(): void {
  ruleExpanded.value = !ruleExpanded.value;
  void nextTick(measureRuleClamp);
}

function measureRuleClamp(): void {
  const el = ruleSavedTextRef.value;
  if (!el || ruleExpanded.value) {
    ruleClamped.value = false;
    return;
  }
  ruleClamped.value = el.scrollHeight > el.clientHeight + 1;
}

function measureListScroll(): void {
  const el = modelListRef.value;
  if (!el) {
    listCanScrollUp.value = false;
    listCanScrollDown.value = false;
    return;
  }
  listCanScrollUp.value = el.scrollTop > 1;
  listCanScrollDown.value = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

watch(
  modelListRef,
  (el, _prev, onCleanup) => {
    listResizeObserver?.disconnect();
    listResizeObserver = undefined;
    if (!el) {
      listCanScrollUp.value = false;
      listCanScrollDown.value = false;
      return;
    }
    measureListScroll();
    if (typeof ResizeObserver !== 'undefined') {
      listResizeObserver = new ResizeObserver(measureListScroll);
      listResizeObserver.observe(el);
      onCleanup(() => listResizeObserver?.disconnect());
    }
  },
  { flush: 'post' },
);

watch(
  ruleSavedTextRef,
  (el, _prev, onCleanup) => {
    ruleResizeObserver?.disconnect();
    ruleResizeObserver = undefined;
    if (!el) return;
    measureRuleClamp();
    void document.fonts?.ready.then(measureRuleClamp);
    if (typeof ResizeObserver !== 'undefined') {
      ruleResizeObserver = new ResizeObserver(measureRuleClamp);
      ruleResizeObserver.observe(el);
      onCleanup(() => ruleResizeObserver?.disconnect());
    }
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  ruleResizeObserver?.disconnect();
  listResizeObserver?.disconnect();
});
</script>

<template>
  <section ref="sectionRef" class="sec">
    <h3 class="sec-title">{{ t('settings.secondaryModelSection') }}</h3>
    <p v-if="hosts.hosts.length > 0" class="sm-scope-hint">{{ t('settings.secondaryModelHintLocalOnly') }}</p>

    <div class="settings-group">
      <div class="row sm-candidates-row">
        <span class="rlabel">
          {{ t('settings.secondaryModelCandidates') }}
          <span
            class="hint"
            :class="{ 'is-danger': hasInvalidEmptyPool }"
            :role="hasInvalidEmptyPool ? 'alert' : undefined"
          >
            {{ candidatesHint }}
          </span>
        </span>
        <div v-if="groups.length > 0" class="select-wrap">
          <SecondaryModelPicker
            ref="pickerRef"
            :summary="summaryText"
            :error="hasInvalidEmptyPool"
            :follow-main="followMain"
            :follow-disabled="followOnly"
            :selected="selectedAliases"
            :all-providers="allProviders"
            :groups="groups"
            @toggle-follow="onToggleFollow"
            @toggle-model="onToggleModel"
            @toggle-provider="onToggleProvider"
          />
        </div>
        <span v-else class="rvalue">{{ summaryText }}</span>
      </div>

      <div
        v-if="items.length > 0"
        class="sm-model-list-wrap"
        :class="{ 'is-scrollable-up': listCanScrollUp, 'is-scrollable-down': listCanScrollDown }"
      >
        <div ref="modelListRef" class="sm-model-list" @scroll="measureListScroll">
          <div v-if="followMain" class="sm-model-row">
            <div class="sm-model-head">
              <div class="sm-line1">
                <div class="sm-title">
                  <span class="sm-name">{{ t('settings.secondaryModelFollowMain') }}</span>
                </div>
                <div class="sm-controls">
                  <IconButton
                    size="sm"
                    tone="danger"
                    :label="t('settings.secondaryModelRemove')"
                    :tooltip="t('settings.secondaryModelRemove')"
                    @click="onToggleFollow"
                  >
                    <Icon name="close" size="sm" />
                  </IconButton>
                </div>
              </div>
              <div class="sm-follow-hint">{{ t('settings.secondaryModelFollowRowHint') }}</div>
            </div>
          </div>

          <div
            v-for="item in items"
            :key="item.alias"
            class="sm-model-row"
            :class="{ 'is-editing': editingDescAlias === item.alias }"
          >
            <div class="sm-model-head">
              <div class="sm-line1">
                <div class="sm-title">
                  <span class="sm-name">{{ optionLabel(item.alias) }}</span>
                  <span v-if="optionProvider(item.alias)" class="sm-provider">{{ optionProvider(item.alias) }}</span>
                  <Badge v-if="!isKnownModel(item.alias)" class="sm-provider-badge" variant="warning" size="sm">
                    {{ t('settings.secondaryModelUnavailable') }}
                  </Badge>
                  <Badge v-else-if="item.providerLocked" class="sm-provider-badge" variant="neutral" size="sm">
                    {{ t('settings.secondaryModelAllProviderModels') }}
                  </Badge>
                </div>
                <div v-if="editingDescAlias !== item.alias" class="sm-controls">
                  <template v-if="isKnownModel(item.alias)">
                    <div
                      v-if="supportsThinking(item.alias) && effortOptionsFor(item.alias).length > 1"
                      class="sm-effort"
                    >
                      <Select
                        size="sm"
                        :model-value="effectiveEffort(item.alias)"
                        :options="effortOptionsFor(item.alias)"
                        :aria-label="`${optionLabel(item.alias)} ${t('settings.secondaryModelEffort')}`"
                        @update:model-value="onEffortChange(item.alias, $event)"
                      />
                    </div>
                    <span v-else-if="supportsThinking(item.alias)" class="hint sm-no-thinking">
                      {{ effortOptionsFor(item.alias)[0]?.label }}
                    </span>
                    <span v-else class="hint sm-no-thinking">{{ t('settings.secondaryModelNoThinking') }}</span>
                  </template>
                  <IconButton
                    size="sm"
                    :label="t('settings.secondaryModelEditDescription')"
                    :tooltip="t('settings.secondaryModelEditDescription')"
                    @click="startEditDesc(item.alias)"
                  >
                    <Icon name="pencil" size="sm" />
                  </IconButton>
                  <IconButton
                    size="sm"
                    tone="danger"
                    :label="t('settings.secondaryModelRemove')"
                    :tooltip="t('settings.secondaryModelRemove')"
                    @click="removeModel(item.alias)"
                  >
                    <Icon name="close" size="sm" />
                  </IconButton>
                </div>
              </div>
              <Tooltip
                v-if="editingDescAlias !== item.alias"
                :text="descTruncated[item.alias] ? item.description : null"
                placement="bottom"
                :max-lines="12"
              >
                <div
                  class="sm-second"
                  :class="{ 'is-empty': !item.description }"
                  role="button"
                  tabindex="0"
                  @click="startEditDesc(item.alias)"
                  @keydown.enter.prevent="startEditDesc(item.alias)"
                  @keydown.space.prevent="startEditDesc(item.alias)"
                  @pointerenter="onDescPointerEnter(item.alias, $event)"
                >
                  {{ item.description || t('settings.secondaryModelAddDescription') }}
                </div>
              </Tooltip>
              <div v-else class="sm-desc-editor">
                <Textarea
                  v-model="descDraft"
                  class="sm-desc-ta"
                  size="sm"
                  :rows="1"
                  :autosize="true"
                  :placeholder="t('settings.secondaryModelDescriptionPlaceholder')"
                  :aria-label="t('settings.secondaryModelEditDescription')"
                  @keydown="onDescKeydown"
                  @keydown.esc.stop="cancelEditDesc"
                  @blur="onDescBlur"
                  @compositionstart="handleCompositionStart"
                  @compositionend="handleCompositionEnd"
                />
                <div class="sm-desc-actions">
                  <Button
                    variant="secondary"
                    size="xs"
                    data-sm-skip-blur-save
                    @pointerdown.prevent
                    @mousedown.prevent
                    @click="cancelEditDesc"
                  >
                    {{ t('common.cancel') }}
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    @pointerdown.prevent
                    @mousedown.prevent
                    @click="saveDesc"
                  >
                    {{ t('settings.secondaryModelSave') }}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="ruleApplicable || rule" class="settings-group sm-rule-card">
      <div class="row" :class="{ 'is-muted': !ruleApplicable }">
        <span class="rlabel">
          {{ t('settings.secondaryModelRuleLabel') }}
          <span v-if="!ruleApplicable" class="hint">
            {{
              !followOnly && candidateCount === 1
                ? t('settings.secondaryModelRuleHintSingle')
                : t('settings.secondaryModelRuleHintFollowOnly')
            }}
          </span>
          <span v-else class="hint">{{ t('settings.secondaryModelRuleHint') }}</span>
        </span>
        <Button
          v-if="ruleApplicable && !ruleEditing"
          variant="secondary"
          size="sm"
          @click="openRuleEditor(rule)"
        >
          {{ rule ? t('settings.secondaryModelRuleEdit') : t('settings.secondaryModelRuleAdd') }}
        </Button>
        <div v-else-if="ruleApplicable && ruleEditing" class="sm-btn-group">
          <Button
            variant="secondary"
            size="sm"
            data-sm-skip-blur-save
            @pointerdown.prevent
            @mousedown.prevent
            @click="cancelRuleEdit"
          >
            {{ t('common.cancel') }}
          </Button>
          <Button
            variant="primary"
            size="sm"
            @pointerdown.prevent
            @mousedown.prevent
            @click="saveRule"
          >
            {{ t('settings.secondaryModelSave') }}
          </Button>
        </div>
        <Button v-else-if="!ruleApplicable && rule" variant="secondary" size="sm" @click="clearRule">
          {{ t('settings.secondaryModelRuleClear') }}
        </Button>
      </div>

      <div v-if="ruleApplicable && ruleEditing" class="sm-rule-body">
        <Textarea
          ref="ruleTextareaRef"
          v-model="ruleDraft"
          class="sm-rule-ta"
          size="sm"
          :rows="1"
          :autosize="true"
          :placeholder="t('settings.secondaryModelRulePlaceholder')"
          :aria-label="t('settings.secondaryModelRuleLabel')"
          @keydown="onRuleKeydown"
          @keydown.esc.stop="cancelRuleEdit"
          @blur="onRuleBlur"
          @compositionstart="handleCompositionStart"
          @compositionend="handleCompositionEnd"
        />
      </div>

      <div v-else-if="rule" class="sm-rule-body" :class="{ 'is-muted': !ruleApplicable }">
        <div class="sm-rule-saved-wrap" :class="{ 'is-clamped': ruleClamped && !ruleExpanded }">
          <div
            ref="ruleSavedTextRef"
            class="sm-rule-saved-text"
            :class="{ 'is-expanded': ruleExpanded, 'is-editable': ruleApplicable }"
            :role="ruleApplicable ? 'button' : undefined"
            :tabindex="ruleApplicable ? 0 : undefined"
            @click="openRuleEditor(rule)"
            @keydown.enter.prevent="openRuleEditor(rule)"
            @keydown.space.prevent="openRuleEditor(rule)"
          >
            {{ rule }}
          </div>
        </div>
        <button
          v-if="ruleExpanded || ruleClamped"
          type="button"
          class="sm-rule-toggle"
          :class="{ 'is-expanded': ruleExpanded }"
          @click="toggleRuleExpanded"
        >
          <span>{{ ruleExpanded ? t('settings.secondaryModelRuleCollapse') : t('settings.secondaryModelRuleExpand') }}</span>
          <Icon name="chevron-down" size="sm" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.sec {
  padding: var(--space-4) 0;
}
.sm-scope-hint {
  margin: calc(var(--space-1) * -1) 0 var(--space-3);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
.hint {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: var(--leading-normal);
  color: var(--color-text-faint);
}
.hint.is-danger {
  color: var(--color-danger);
}
.sm-candidates-row .hint {
  overflow-wrap: anywhere;
}
.sm-model-list-wrap {
  position: relative;
  border-top: var(--p-hairline) solid var(--color-line);
}
.sm-model-list-wrap.is-scrollable-up::before,
.sm-model-list-wrap.is-scrollable-down::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 24px;
  pointer-events: none;
  z-index: 1;
}
.sm-model-list-wrap.is-scrollable-up::before {
  top: 0;
  background: linear-gradient(var(--color-surface), transparent);
}
.sm-model-list-wrap.is-scrollable-down::after {
  bottom: 0;
  background: linear-gradient(transparent, var(--color-surface));
}
.sm-model-list {
  max-height: min(320px, 40vh);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: auto;
}
.sm-model-row + .sm-model-row {
  border-top: var(--p-hairline) solid var(--color-line);
}
.sm-model-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px var(--space-4);
}
.sm-line1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 32px;
}
.sm-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 6px;
}
.sm-name {
  flex: 0 1 auto;
  min-width: 0;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: 20px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-provider {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-provider::before {
  content: '·';
  margin-right: 6px;
  opacity: 0.65;
}
.sm-provider-badge {
  flex: none;
}
.sm-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}
.sm-effort {
  width: 112px;
  flex: none;
}
.sm-no-thinking {
  padding: 0 var(--space-1);
  white-space: nowrap;
}
.sm-follow-hint {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sm-second {
  align-self: flex-start;
  min-width: 0;
  max-width: 100%;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.sm-second:hover {
  color: var(--color-text);
}
.sm-second:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
  border-radius: var(--radius-xs);
}
.sm-second.is-empty {
  color: var(--color-text-faint);
}
.sm-second.is-empty:hover {
  color: var(--color-accent);
}
.sm-desc-editor {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}
.sm-desc-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: -3px 0;
}
.sm-model-row .sm-desc-ta,
.sm-rule-body .sm-rule-ta {
  --sm-field-inset-x: 6px;
  --sm-field-inset-y: 3px;
  display: block;
  min-height: 0;
  padding: calc(var(--sm-field-inset-y) - 1px) calc(var(--sm-field-inset-x) - 1px);
  border: 1px solid var(--color-accent);
  border-radius: var(--radius-xs);
  background: var(--color-surface-overlay);
  box-shadow: none;
  resize: none;
}
.sm-model-row .sm-desc-ta:focus,
.sm-rule-body .sm-rule-ta:focus {
  border-color: var(--color-accent);
  box-shadow: none;
}
.sm-model-row .sm-desc-ta {
  flex: 1;
  width: auto;
  margin: calc(-1 * var(--sm-field-inset-y)) 0 calc(-1 * var(--sm-field-inset-y)) calc(-1 * var(--sm-field-inset-x));
  max-height: 96px;
  font-size: var(--text-xs);
  line-height: 18px;
}
.sm-rule-body .sm-rule-ta {
  width: calc(100% + 2 * var(--sm-field-inset-x));
  margin: calc(-1 * var(--sm-field-inset-y)) calc(-1 * var(--sm-field-inset-x));
  max-height: 186px;
  font-size: var(--text-sm);
  line-height: 20px;
}
.sm-desc-ta.is-autosize,
.sm-rule-ta.is-autosize {
  overflow-x: hidden;
  overflow-y: auto;
}
.sm-btn-group {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sm-rule-card {
  margin-top: var(--space-3);
}
.row.is-muted .rlabel,
.row.is-muted .hint,
.sm-rule-body.is-muted .sm-rule-saved-text {
  color: var(--color-text-faint);
}
.sm-rule-body {
  padding: var(--space-3) var(--space-4) var(--space-4);
  border-top: var(--p-hairline) solid var(--color-line);
}
.sm-rule-saved-wrap {
  position: relative;
}
.sm-rule-saved-text {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  line-height: 20px;
  max-height: 80px;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.sm-rule-saved-text.is-editable {
  cursor: pointer;
  border-radius: var(--radius-xs);
}
.sm-rule-saved-text.is-editable:hover {
  color: var(--color-text);
}
.sm-rule-saved-text.is-editable:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.sm-rule-saved-wrap.is-clamped::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 22px;
  background: linear-gradient(transparent, var(--color-surface));
  pointer-events: none;
}
.sm-rule-saved-text.is-expanded {
  max-height: none;
  overflow: visible;
}
.sm-rule-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: 6px;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  cursor: pointer;
}
.sm-rule-toggle:hover {
  color: var(--color-text);
}
.sm-rule-toggle :deep(svg) {
  width: 12px;
  height: 12px;
  transition: transform var(--duration-base) var(--ease-out);
}
.sm-rule-toggle.is-expanded :deep(svg) {
  transform: rotate(180deg);
}
@media (max-width: 640px) {
  .row {
    align-items: flex-start;
    flex-direction: column;
  }
  .select-wrap {
    width: 100%;
    max-width: none;
  }
  .sm-line1 {
    flex-wrap: wrap;
  }
}
</style>
