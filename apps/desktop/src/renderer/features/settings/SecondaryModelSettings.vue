<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  Icon,
  IconButton,
  isImeKeyEvent,
  Select,
  Textarea,
  Tooltip,
} from '../../ui';
import type { AppCloudSecondaryModel, AppConfig, SecondaryModelConfigPatch } from '../../core/api';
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
} from '../../core/lib';
import { useConfirmDialog } from '../../client/composables';
import { hostsStore, modelsStore } from '../../client/stores';
import SecondaryModelPicker, { type SecondaryModelGroup } from './SecondaryModelPicker.vue';

const props = defineProps<{
  config?: AppConfig['secondaryModel'];
  cloudDefault?: AppCloudSecondaryModel | null;
  groups: SecondaryModelGroup[];
  modelInfoById: Record<string, ModelThinkingInfo>;
}>();

const emit = defineEmits<{
  update: [patch: SecondaryModelConfigPatch | null];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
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
const pickerOpen = ref(false);

let lastEmitted: { value: AppConfig['secondaryModel']; sig: string } | null = null;
let lastSyncedSig: string | null = null;

const optionById = computed(() => {
  const map: Record<string, { label: string; provider: string }> = {};
  for (const group of props.groups) {
    for (const option of group.options) {
      map[option.id] = { label: option.label, provider: group.provider };
    }
  }
  return map;
});

const pickerGroups = computed<SecondaryModelGroup[]>(() => [
  ...props.groups,
  ...allProviders.value
    .filter((provider) => !props.groups.some((group) => group.provider === provider))
    .map((provider) => ({ provider, options: [] })),
]);

const selectedAliases = computed(() => items.value.map((item) => item.alias));
const isEmptySelection = computed(
  () => !followMain.value && items.value.length === 0 && allProviders.value.length === 0,
);
const hasInvalidEmptyPool = computed(
  () => !followMain.value && items.value.length === 0 && allProviders.value.length > 0,
);

const candidateCount = computed(() => items.value.length + (followMain.value ? 1 : 0));

const cloudSummary = computed(() => {
  const cloud = props.cloudDefault;
  if (!cloud) return '';
  const names = Object.keys(cloud.models).map((alias) => optionLabel(alias));
  if (cloud.followMain === true) names.unshift(t('settings.secondaryModelFollowMain'));
  const shown = names.slice(0, 2).join(' · ');
  return names.length > 2 ? `${shown} +${names.length - 2}` : shown;
});

function emptyProvidersSummary(): string {
  if (allProviders.value.length === 1) {
    return t('settings.secondaryModelEmptyProviderSummary', {
      provider: providerDisplayName(allProviders.value[0]!, t, providerCatalog.providers),
    });
  }
  return t('settings.secondaryModelEmptyProvidersSummary', { count: allProviders.value.length });
}

const summaryText = computed(() => {
  if (isEmptySelection.value) return t('settings.secondaryModelSelectAtLeastOne');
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
  if (isEmptySelection.value) return t('settings.secondaryModelHintSelectAtLeastOne');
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

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).toSorted()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) sorted[key] = canonicalize(entry);
    }
    return sorted;
  }
  return value;
}

function signatureOf(value: AppConfig['secondaryModel']): string {
  if (!value || Object.keys(value).length === 0) return 'null';
  return JSON.stringify(canonicalize(value));
}

function committedConfig(): AppConfig['secondaryModel'] {
  return lastEmitted === null ? props.config : lastEmitted.value;
}

function restoreCommittedSelection(): void {
  if (!isEmptySelection.value) return;
  const selection = readSecondaryModelSelection(committedConfig(), props.groups);
  followMain.value = selection.followMain;
  allProviders.value = selection.allProviders;
  items.value = selection.items;
  void nextTick(() => {
    measureListScroll();
    measureRuleClamp();
  });
}

function emitConfig(next: AppConfig['secondaryModel']): void {
  const base = committedConfig();
  const sig = signatureOf(next);
  if (sig === signatureOf(base)) return;
  const patch = toSecondaryModelConfigPatch(base, next);
  lastEmitted = { value: next, sig };
  emit('update', patch);
}

function emitSelection(): void {
  if (isEmptySelection.value) {
    if (pickerOpen.value) {
      void nextTick(() => {
        measureListScroll();
        measureRuleClamp();
      });
      return;
    }
    followMain.value = true;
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
    if (nextSig === lastEmitted.sig) {
      lastEmitted = null;
      lastSyncedSig = nextSig;
    }
    if (!isEmptySelection.value) {
      items.value = arrangeProviderModels(items.value, props.groups, allProviders.value);
    }
    return;
  }
  if (pickerOpen.value && isEmptySelection.value && nextSig === lastSyncedSig) {
    return;
  }
  lastSyncedSig = nextSig;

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

function onToggleFollow(): void {
  followMain.value = !followMain.value;
  emitSelection();
}

function onToggleProvider(provider: string): void {
  if (allProviders.value.includes(provider)) {
    const group = props.groups.find((entry) => entry.provider === provider);
    const groupIds = new Set(group?.options.map((option) => option.id) ?? []);
    if (editingDescAlias.value !== null && groupIds.has(editingDescAlias.value)) {
      editingDescAlias.value = null;
    }
    allProviders.value = allProviders.value.filter((id) => id !== provider);
    items.value = items.value.filter((item) => !groupIds.has(item.alias));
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
  items.value = arrangeProviderModels(
    [...items.value, { alias, description: '', effort: '' }],
    props.groups,
    allProviders.value,
  );
  emitSelection();
}

async function removeModel(alias: string, confirmProviderRelease = false): Promise<void> {
  if (items.value.find((item) => item.alias === alias)?.providerLocked === true) {
    await releaseProviderModel(alias, confirmProviderRelease);
    return;
  }
  if (editingDescAlias.value === alias) editingDescAlias.value = null;
  items.value = items.value.filter((item) => item.alias !== alias);
  emitSelection();
}

async function releaseProviderModel(alias: string, shouldConfirm = false): Promise<void> {
  const findGroup = () =>
    props.groups.find(
      (entry) =>
        allProviders.value.includes(entry.provider) &&
        entry.options.some((option) => option.id === alias),
    );
  let group = findGroup();
  if (!group) return;
  if (shouldConfirm && group.options.length > 1) {
    const confirmed = await confirm({
      title: t('settings.secondaryModelReleaseProviderTitle', {
        provider: providerDisplayName(group.provider, t, providerCatalog.providers),
      }),
      message: t('settings.secondaryModelReleaseProviderMessage', {
        model: optionLabel(alias),
      }),
      confirmLabel: t('settings.secondaryModelRemove'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!confirmed) return;
    group = findGroup();
    if (!group) return;
  }
  const groupIds = new Set(group.options.map((option) => option.id));
  if (editingDescAlias.value === alias) editingDescAlias.value = null;
  allProviders.value = allProviders.value.filter((id) => id !== group.provider);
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

function hasActiveTextSelection(container: EventTarget | null): boolean {
  if (!(container instanceof Node)) return false;
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || selection.toString().length === 0) return false;
  return (
    (selection.anchorNode !== null && container.contains(selection.anchorNode)) ||
    (selection.focusNode !== null && container.contains(selection.focusNode))
  );
}

function focusDescTrigger(alias: string): void {
  void nextTick(() => {
    measureListScroll();
    const rows = sectionRef.value?.querySelectorAll<HTMLElement>('.sm-model-row[data-alias]');
    const row = [...(rows ?? [])].find((el) => el.dataset.alias === alias);
    row?.querySelector<HTMLElement>('.sm-second')?.focus({ preventScroll: true });
  });
}

function focusRuleTrigger(): void {
  void nextTick(() => {
    const target =
      ruleSavedTextRef.value ??
      sectionRef.value?.querySelector<HTMLButtonElement>('.sm-rule-trigger');
    target?.focus({ preventScroll: true });
  });
}

function onDescTriggerClick(alias: string, event: MouseEvent): void {
  if (hasActiveTextSelection(event.currentTarget)) return;
  startEditDesc(alias);
}

function onRuleTextClick(event: MouseEvent): void {
  if (hasActiveTextSelection(event.currentTarget)) return;
  openRuleEditor();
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
    measureListScroll();
    const row = sectionRef.value?.querySelector<HTMLElement>('.sm-model-row.is-editing');
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLTextAreaElement>('.sm-desc-ta')?.focus({ preventScroll: true });
  });
}

function cancelEditDesc(restoreFocus = false): void {
  const alias = editingDescAlias.value;
  editingDescAlias.value = null;
  if (restoreFocus && alias !== null) focusDescTrigger(alias);
  else void nextTick(measureListScroll);
}

function onEditorSaveShortcut(event: KeyboardEvent, save: () => void): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isImeKeyEvent(event)) {
    event.preventDefault();
    save();
  }
}

function onEditorEscape(event: KeyboardEvent, cancel: () => void): void {
  if (!isImeKeyEvent(event)) cancel();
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

function saveDesc(restoreFocus = false): void {
  const alias = editingDescAlias.value;
  if (alias === null) return;
  const description = normalizeSecondaryModelDescription(descDraft.value);
  editingDescAlias.value = null;
  const current = items.value.find((item) => item.alias === alias);
  if (current && current.description !== description) {
    items.value = items.value.map((item) => (item.alias === alias ? { ...item, description } : item));
    emitSelection();
  } else {
    void nextTick(measureListScroll);
  }
  if (restoreFocus) focusDescTrigger(alias);
}

function onDescPointerEnter(alias: string, event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement;
  const item = items.value.find((entry) => entry.alias === alias);
  const truncated = Boolean(item?.description) && el.scrollWidth > el.clientWidth + 1;
  if (!truncated && !(alias in descTruncated.value)) return;
  descTruncated.value = { ...descTruncated.value, [alias]: truncated };
}

function openRuleEditor(): void {
  if (pickerOpen.value && isEmptySelection.value) return;
  saveDesc();
  ruleEditOriginal = rule.value;
  ruleDraft.value = rule.value;
  ruleEditing.value = true;
  void nextTick(() => {
    const el = ruleTextareaRef.value?.el;
    el?.closest('.sm-rule-body')?.scrollIntoView({ block: 'nearest' });
    el?.focus({ preventScroll: true });
  });
}

function cancelRuleEdit(restoreFocus = false): void {
  ruleEditing.value = false;
  if (restoreFocus) focusRuleTrigger();
}

function onRuleBlur(event: FocusEvent): void {
  if (shouldSkipBlurSave(event)) return;
  saveRule();
}

function saveRule(restoreFocus = false): void {
  if (!ruleEditing.value) return;
  const nextRule = ruleDraft.value.trim();
  ruleEditing.value = false;
  ruleExpanded.value = false;
  if (nextRule !== rule.value) {
    rule.value = nextRule;
    emitSelection();
  }
  void nextTick(measureRuleClamp);
  if (restoreFocus) focusRuleTrigger();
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

function measureOnResize(target: Ref<HTMLElement | null>, measure: () => void): void {
  watch(
    target,
    (el, _prev, onCleanup) => {
      measure();
      if (!el || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    },
    { flush: 'post' },
  );
}

measureOnResize(modelListRef, measureListScroll);
measureOnResize(ruleSavedTextRef, measureRuleClamp);
void document.fonts?.ready.then(measureRuleClamp);

onBeforeUnmount(() => {
  restoreCommittedSelection();
  saveDesc();
  saveRule();
});
</script>

<template>
  <section ref="sectionRef" class="sec">
    <h3 class="sec-title">{{ t('settings.secondaryModelSection') }}</h3>
    <p v-if="hosts.hosts.length > 0" class="sm-scope-hint">{{ t('settings.secondaryModelHintLocalOnly') }}</p>
    <p v-if="cloudDefault" class="sm-scope-hint" data-testid="secondary-model-cloud-hint">
      {{ t('settings.secondaryModelCloudHint', { models: cloudSummary }) }}
    </p>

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
        <div v-if="pickerGroups.length > 0" class="select-wrap">
          <SecondaryModelPicker
            :summary="summaryText"
            :placeholder="isEmptySelection"
            :prevent-close="isEmptySelection"
            :error="hasInvalidEmptyPool"
            :follow-main="followMain"
            :selected="selectedAliases"
            :all-providers="allProviders"
            :groups="pickerGroups"
            @open-change="pickerOpen = $event"
            @discard="restoreCommittedSelection"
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
                <div class="sm-model-info">
                  <div class="sm-title">
                    <span class="sm-name">{{ t('settings.secondaryModelFollowMain') }}</span>
                  </div>
                  <div class="sm-follow-hint">{{ t('settings.secondaryModelFollowRowHint') }}</div>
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
            </div>
          </div>

          <div
            v-for="item in items"
            :key="item.alias"
            :data-alias="item.alias"
            class="sm-model-row"
            :class="{ 'is-editing': editingDescAlias === item.alias }"
          >
            <div class="sm-model-head">
              <div class="sm-line1">
                <div class="sm-model-info">
                  <div class="sm-title">
                    <span class="sm-name">{{ optionLabel(item.alias) }}</span>
                    <span v-if="optionProvider(item.alias)" class="sm-provider">{{ optionProvider(item.alias) }}</span>
                    <Badge v-if="!isKnownModel(item.alias)" class="sm-provider-badge" variant="warning" size="sm">
                      {{ t('settings.secondaryModelUnavailable') }}
                    </Badge>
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
                      @click="onDescTriggerClick(item.alias, $event)"
                      @keydown.enter.prevent="startEditDesc(item.alias)"
                      @keydown.space.prevent="startEditDesc(item.alias)"
                      @pointerenter="onDescPointerEnter(item.alias, $event)"
                    >
                      {{ item.description || t('settings.secondaryModelAddDescription') }}
                    </div>
                  </Tooltip>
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
                    @click="removeModel(item.alias, true)"
                  >
                    <Icon name="close" size="sm" />
                  </IconButton>
                </div>
              </div>
              <div v-if="editingDescAlias === item.alias" class="sm-editor sm-desc-editor">
                <Textarea
                  v-model="descDraft"
                  class="sm-desc-ta"
                  size="sm"
                  :rows="2"
                  :autosize="true"
                  :placeholder="t('settings.secondaryModelDescriptionPlaceholder')"
                  :aria-label="t('settings.secondaryModelEditDescription')"
                  @keydown="onEditorSaveShortcut($event, () => saveDesc(true))"
                  @keydown.esc.stop="onEditorEscape($event, () => cancelEditDesc(true))"
                  @blur="onDescBlur"
                />
                <div class="sm-editor-actions">
                  <Button
                    variant="secondary"
                    data-sm-skip-blur-save
                    @pointerdown.prevent
                    @mousedown.prevent
                    @click="cancelEditDesc(false)"
                  >
                    {{ t('common.cancel') }}
                  </Button>
                  <Button
                    variant="primary"
                    @pointerdown.prevent
                    @mousedown.prevent
                    @click="saveDesc(false)"
                  >
                    {{ t('settings.secondaryModelSave') }}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="row sm-rule-row" :class="{ 'has-body': ruleEditing || Boolean(rule) }">
        <span class="rlabel">
          {{ t('settings.secondaryModelRuleLabel') }}
          <span class="hint">{{ t('settings.secondaryModelRuleHint') }}</span>
        </span>
        <Button v-if="!ruleEditing" class="sm-rule-trigger" variant="secondary" @click="openRuleEditor">
          {{ rule ? t('settings.secondaryModelRuleEdit') : t('settings.secondaryModelRuleAdd') }}
        </Button>
      </div>

      <div v-if="ruleEditing" class="sm-rule-body">
        <div class="sm-editor">
          <Textarea
            ref="ruleTextareaRef"
            v-model="ruleDraft"
            class="sm-rule-ta"
            size="sm"
            :rows="3"
            :autosize="true"
            :placeholder="t('settings.secondaryModelRulePlaceholder')"
            :aria-label="t('settings.secondaryModelRuleLabel')"
            @keydown="onEditorSaveShortcut($event, () => saveRule(true))"
            @keydown.esc.stop="onEditorEscape($event, () => cancelRuleEdit(true))"
            @blur="onRuleBlur"
          />
          <div class="sm-editor-actions">
            <Button
              variant="secondary"
              data-sm-skip-blur-save
              @pointerdown.prevent
              @mousedown.prevent
              @click="cancelRuleEdit(false)"
            >
              {{ t('common.cancel') }}
            </Button>
            <Button
              variant="primary"
              @pointerdown.prevent
              @mousedown.prevent
              @click="saveRule(false)"
            >
              {{ t('settings.secondaryModelSave') }}
            </Button>
          </div>
        </div>
      </div>

      <div v-else-if="rule" class="sm-rule-body">
        <div class="sm-rule-saved-wrap" :class="{ 'is-clamped': ruleClamped && !ruleExpanded }">
          <div
            ref="ruleSavedTextRef"
            class="sm-rule-saved-text"
            :class="{ 'is-expanded': ruleExpanded }"
            role="button"
            tabindex="0"
            @click="onRuleTextClick"
            @keydown.enter.prevent="openRuleEditor"
            @keydown.space.prevent="openRuleEditor"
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
  --sm-list-indent: var(--space-4);
  --sm-scrollbar-w: var(--space-1-5);
  position: relative;
  margin-inline: calc(var(--space-4) + var(--sm-list-indent)) var(--space-4);
  border-top: var(--p-hairline) solid var(--color-line);
}
.sm-model-list-wrap.is-scrollable-up::before,
.sm-model-list-wrap.is-scrollable-down::after {
  content: '';
  position: absolute;
  left: calc(-1 * var(--sm-list-indent));
  right: 0;
  height: var(--space-6);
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
  margin-inline: calc(-1 * var(--sm-list-indent)) calc(-1 * var(--space-4));
  padding-inline: var(--sm-list-indent) calc(var(--space-4) - var(--sm-scrollbar-w));
  scrollbar-gutter: stable;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: auto;
}
@supports not selector(::-webkit-scrollbar) {
  .sm-model-list {
    padding-right: var(--space-4);
    scrollbar-gutter: auto;
  }
}
.sm-model-row + .sm-model-row {
  border-top: var(--p-hairline) solid var(--color-line);
}
.sm-model-head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: calc(var(--space-2) + var(--space-05)) 0;
}
.sm-line1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.sm-model-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
}
.sm-title {
  min-width: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
}
.sm-name {
  flex: 0 1 auto;
  min-width: 0;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--leading-normal);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-provider,
.sm-follow-hint,
.sm-second {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-provider,
.sm-follow-hint {
  color: var(--color-text-faint);
}
.sm-provider {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
}
.sm-provider::before {
  content: '·';
  margin-right: var(--space-1-5);
  opacity: 0.65;
}
.sm-provider-badge {
  flex: none;
}
.sm-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
}
.sm-effort {
  width: 112px;
  flex: none;
}
.sm-no-thinking {
  padding: 0 var(--space-1);
  white-space: nowrap;
}
.sm-second {
  align-self: flex-start;
  min-width: 0;
  max-width: 100%;
  color: var(--color-text-muted);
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
.sm-editor {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.sm-editor-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
.sm-desc-ta {
  max-height: 132px;
}
.sm-rule-ta {
  max-height: 186px;
}
.sm-desc-ta.is-autosize,
.sm-rule-ta.is-autosize {
  overflow-x: hidden;
  overflow-y: auto;
}
.settings-group > .row.sm-rule-row.has-body {
  padding-bottom: var(--space-3);
}
.sm-rule-body {
  display: flow-root;
  padding: 0 var(--space-4) var(--space-4);
}
.sm-rule-saved-wrap {
  position: relative;
}
.sm-rule-saved-text {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  line-height: var(--leading-normal);
  max-height: calc(4 * 1em * var(--leading-normal));
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  cursor: pointer;
  border-radius: var(--radius-xs);
}
.sm-rule-saved-text:hover {
  color: var(--color-text);
}
.sm-rule-saved-text:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.sm-rule-saved-wrap.is-clamped::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: var(--space-6);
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
  margin-top: var(--space-1-5);
  padding: var(--space-05) 0;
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
  width: var(--space-3);
  height: var(--space-3);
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
