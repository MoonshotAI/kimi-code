<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  Icon,
  IconButton,
  isImeKeyEvent,
  Link,
  Select,
  Textarea,
  Tooltip,
} from '../../ui';
import type { AppConfig, SecondaryModelConfigPatch } from '../../core/api';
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
import ModelPoolMenu, { type ModelPoolGroup } from './ModelPoolMenu.vue';
import { ExpandToggle, SettingsRow, SettingsSection } from './ui';

const COLLAPSED_MODEL_ROWS = 3;
const DESC_AUTOSIZE = { minRows: 2, maxRows: 6 };
const RULE_AUTOSIZE = { minRows: 4, maxRows: 6 };

const props = defineProps<{
  config?: AppConfig['secondaryModel'];
  groups: ModelPoolGroup[];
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
const modelsExpanded = ref(false);

const ruleEditing = ref(false);
const ruleDraft = ref('');
let ruleEditOriginal = '';
const ruleExpanded = ref(false);
const ruleClamped = ref(false);
const ruleTextareaRef = ref<InstanceType<typeof Textarea> | null>(null);
const ruleSavedTextRef = ref<HTMLElement | null>(null);

const descTruncated = ref<Record<string, boolean>>({});

let lastEmitted: { value: AppConfig['secondaryModel']; sig: string } | null = null;

const optionById = computed(() => {
  const map: Record<string, { label: string; provider: string }> = {};
  for (const group of props.groups) {
    for (const option of group.options) {
      map[option.id] = { label: option.label, provider: group.provider };
    }
  }
  return map;
});

const menuGroups = computed<ModelPoolGroup[]>(() => [
  ...props.groups,
  ...allProviders.value
    .filter((provider) => !props.groups.some((group) => group.provider === provider))
    .map((provider) => ({ provider, options: [] })),
]);

const selectedAliases = computed(() => items.value.map((item) => item.alias));
const isUnconfigured = computed(
  () => followMain.value && items.value.length === 0 && allProviders.value.length === 0,
);
const hasInvalidEmptyPool = computed(
  () => !followMain.value && items.value.length === 0 && allProviders.value.length > 0,
);
const candidateCount = computed(() => items.value.length + (followMain.value ? 1 : 0));

const visibleItems = computed(() =>
  modelsExpanded.value ? items.value : items.value.slice(0, COLLAPSED_MODEL_ROWS),
);
const canToggleModels = computed(() => items.value.length > COLLAPSED_MODEL_ROWS);
const showRuleAction = computed(
  () => !ruleEditing.value && (!isUnconfigured.value || rule.value.length > 0),
);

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
      ? `${t('settings.followMainModel')} · ${emptySummary}`
      : emptySummary;
  }
  if (followMain.value) {
    return items.value.length === 0
      ? t('settings.followMainModel')
      : t('settings.secondaryModelFollowPlus', { n: items.value.length });
  }
  return t('settings.secondaryModelSelectedCount', { n: items.value.length }, items.value.length);
});

const candidatesHint = computed(() => {
  if (isUnconfigured.value) return t('settings.secondaryModelHintFollowOnly');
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

function emitConfig(next: AppConfig['secondaryModel']): void {
  const base = committedConfig();
  const sig = signatureOf(next);
  if (sig === signatureOf(base)) return;
  const patch = toSecondaryModelConfigPatch(base, next);
  lastEmitted = { value: next, sig };
  emit('update', patch);
}

function emitSelection(): void {
  allProviders.value = allProviders.value.filter(
    (provider) => (props.groups.find((group) => group.provider === provider)?.options.length ?? 0) > 0,
  );
  emitConfig(
    buildSecondaryModelConfig({
      followMain: followMain.value,
      allProviders: allProviders.value,
      items: items.value,
      rule: rule.value,
    }),
  );
  void nextTick(measureRuleClamp);
}

function syncFromConfig(next: AppConfig['secondaryModel']): void {
  const nextSig = signatureOf(next);
  if (lastEmitted !== null) {
    if (nextSig === lastEmitted.sig) lastEmitted = null;
    items.value = arrangeProviderModels(items.value, props.groups, allProviders.value);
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
  void nextTick(measureRuleClamp);
}

watch([() => props.config, () => props.groups], () => syncFromConfig(props.config), {
  immediate: true,
  deep: true,
});

function isLastProviderCandidate(provider: string): boolean {
  if (followMain.value) return false;
  const group = props.groups.find((entry) => entry.provider === provider);
  const groupIds = new Set(group?.options.map((option) => option.id) ?? []);
  if (items.value.some((item) => !groupIds.has(item.alias))) return false;
  return !allProviders.value.some((id) => {
    if (id === provider) return false;
    const other = props.groups.find((entry) => entry.provider === id);
    return (other?.options.length ?? 0) > 0;
  });
}

async function onToggleProvider(provider: string): Promise<void> {
  if (allProviders.value.includes(provider)) {
    if (isLastProviderCandidate(provider)) {
      if (!(await confirmSwitchToFollow()) || !isLastProviderCandidate(provider)) return;
      editingDescAlias.value = null;
      followMain.value = true;
      allProviders.value = [];
      items.value = [];
      emitSelection();
      return;
    }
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

function onToggleFollow(): void {
  if (followMain.value && items.value.length === 0) return;
  followMain.value = !followMain.value;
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

function isLastCandidate(alias: string): boolean {
  if (followMain.value) return false;
  if (items.value.some((item) => item.alias !== alias)) return false;
  return !allProviders.value.some((provider) => {
    const group = props.groups.find((entry) => entry.provider === provider);
    return (group?.options ?? []).some((option) => option.id !== alias);
  });
}

async function confirmSwitchToFollow(): Promise<boolean> {
  return confirm({
    title: t('settings.secondaryModelSwitchToFollowTitle'),
    message: t('settings.secondaryModelSwitchToFollowMessage'),
    confirmLabel: t('settings.secondaryModelSwitchToFollowConfirm'),
    cancelLabel: t('common.cancel'),
    variant: 'primary',
  });
}

async function removeModel(alias: string, confirmProviderRelease = false): Promise<void> {
  if (isLastCandidate(alias)) {
    if (!(await confirmSwitchToFollow()) || !isLastCandidate(alias)) return;
    if (editingDescAlias.value === alias) editingDescAlias.value = null;
    followMain.value = true;
    allProviders.value = [];
    items.value = [];
    emitSelection();
    return;
  }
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

function onToggleModelsExpanded(expanded: boolean): void {
  if (!expanded && editingDescAlias.value !== null) {
    const index = items.value.findIndex((item) => item.alias === editingDescAlias.value);
    if (index >= COLLAPSED_MODEL_ROWS) saveDesc();
  }
  modelsExpanded.value = expanded;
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
    const row = sectionRef.value?.querySelector<HTMLElement>('.sm-model-row.is-editing');
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLTextAreaElement>('.sm-desc-ta')?.focus({ preventScroll: true });
  });
}

function cancelEditDesc(restoreFocus = false): void {
  const alias = editingDescAlias.value;
  editingDescAlias.value = null;
  if (restoreFocus && alias !== null) focusDescTrigger(alias);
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

function measureRuleClamp(): void {
  const el = ruleSavedTextRef.value;
  if (!el || ruleExpanded.value) {
    ruleClamped.value = false;
    return;
  }
  ruleClamped.value = el.scrollHeight > el.clientHeight + 1;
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

measureOnResize(ruleSavedTextRef, measureRuleClamp);
void document.fonts?.ready.then(measureRuleClamp);

onBeforeUnmount(() => {
  saveDesc();
  saveRule();
});
</script>

<template>
  <div ref="sectionRef">
    <SettingsSection
      :title="t('settings.secondaryModelSection')"
      :description="hosts.hosts.length > 0 ? t('settings.secondaryModelHintLocalOnly') : undefined"
    >
      <div class="sm-candidates" :role="hasInvalidEmptyPool ? 'alert' : undefined">
        <SettingsRow
          lines="two"
          :tone="hasInvalidEmptyPool ? 'danger' : 'neutral'"
          :label="t('settings.secondaryModelCandidates')"
          :description="candidatesHint"
        >
          <template #trail>
            <ModelPoolMenu
              v-if="menuGroups.length > 0"
              :summary="summaryText"
              :error="hasInvalidEmptyPool"
              :follow-main="followMain"
              :follow-disabled="followMain && items.length === 0"
              :selected="selectedAliases"
              :all-providers="allProviders"
              :groups="menuGroups"
              @toggle-follow="onToggleFollow"
              @toggle-model="onToggleModel"
              @toggle-provider="onToggleProvider"
            />
            <span v-else class="sm-value">{{ summaryText }}</span>
          </template>
        </SettingsRow>
      </div>

      <div v-if="items.length > 0" class="sm-models">
        <div v-if="followMain" class="sm-model-row">
          <div class="sm-model-head">
            <div class="sm-line1">
              <div class="sm-model-info">
                <div class="sm-title">
                  <span class="sm-name">{{ t('settings.followMainModel') }}</span>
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
          v-for="item in visibleItems"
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
                  <Badge v-if="!isKnownModel(item.alias)" class="sm-provider-badge" tone="warning" size="sm">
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
                      variant="outlined"
                      size="sm"
                      menu-align="end"
                      :menu-min-width="160"
                      :model-value="effectiveEffort(item.alias)"
                      :options="effortOptionsFor(item.alias)"
                      :aria-label="`${optionLabel(item.alias)} ${t('settings.secondaryModelEffort')}`"
                      @update:model-value="onEffortChange(item.alias, $event)"
                    />
                  </div>
                  <span v-else-if="supportsThinking(item.alias)" class="sm-meta">
                    {{ effortOptionsFor(item.alias)[0]?.label }}
                  </span>
                  <span v-else class="sm-meta">{{ t('settings.secondaryModelNoThinking') }}</span>
                </template>
                <div class="sm-actions">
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
            </div>
            <div v-if="editingDescAlias === item.alias" class="sm-editor sm-desc-editor">
              <Textarea
                v-model="descDraft"
                class="sm-desc-ta"
                size="sm"
                :rows="2"
                :autosize="DESC_AUTOSIZE"
                :placeholder="t('settings.secondaryModelDescriptionPlaceholder')"
                :aria-label="t('settings.secondaryModelEditDescription')"
                @keydown="onEditorSaveShortcut($event, () => saveDesc(true))"
                @keydown.esc.stop="onEditorEscape($event, () => cancelEditDesc(true))"
                @blur="onDescBlur"
              />
              <div class="sm-editor-actions">
                <Button
                  variant="secondary"
                  size="xs"
                  data-sm-skip-blur-save
                  @pointerdown.prevent
                  @mousedown.prevent
                  @click="cancelEditDesc(false)"
                >
                  {{ t('common.cancel') }}
                </Button>
                <Button
                  variant="primary"
                  size="xs"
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

        <div v-if="canToggleModels" class="sm-models-toggle">
          <ExpandToggle
            :expanded="modelsExpanded"
            :label="modelsExpanded ? t('settings.secondaryModelRuleCollapse') : t('settings.secondaryModelRuleExpand')"
            @update:expanded="onToggleModelsExpanded"
          />
        </div>
      </div>

      <div class="sm-rule-block" :class="{ 'has-body': ruleEditing || Boolean(rule) }">
        <SettingsRow
          lines="two"
          :label="t('settings.secondaryModelRuleLabel')"
          :description="t('settings.secondaryModelRuleHint')"
        >
          <template v-if="showRuleAction" #trail>
            <Link variant="muted" class="sm-rule-trigger" @click="openRuleEditor">
              {{ rule ? t('settings.secondaryModelRuleEdit') : t('settings.secondaryModelRuleAdd') }}
            </Link>
          </template>
        </SettingsRow>

        <div v-if="ruleEditing" class="sm-rule-body">
          <div class="sm-editor">
            <Textarea
              ref="ruleTextareaRef"
              v-model="ruleDraft"
              class="sm-rule-ta"
              size="sm"
              :rows="3"
              :autosize="RULE_AUTOSIZE"
              :placeholder="t('settings.secondaryModelRulePlaceholder')"
              :aria-label="t('settings.secondaryModelRuleLabel')"
              @keydown="onEditorSaveShortcut($event, () => saveRule(true))"
              @keydown.esc.stop="onEditorEscape($event, () => cancelRuleEdit(true))"
              @blur="onRuleBlur"
            />
            <div class="sm-editor-actions">
              <Button
                variant="secondary"
                size="xs"
                data-sm-skip-blur-save
                @pointerdown.prevent
                @mousedown.prevent
                @click="cancelRuleEdit(false)"
              >
                {{ t('common.cancel') }}
              </Button>
              <Button
                variant="primary"
                size="xs"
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
          <ExpandToggle
            v-if="ruleExpanded || ruleClamped"
            class="sm-rule-toggle"
            :expanded="ruleExpanded"
            :label="ruleExpanded ? t('settings.secondaryModelRuleCollapse') : t('settings.secondaryModelRuleExpand')"
            @update:expanded="ruleExpanded = $event"
          />
        </div>
      </div>
    </SettingsSection>
  </div>
</template>

<style scoped>
.sm-value {
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-candidates :deep(.settings-row__hint-text) {
  overflow-wrap: anywhere;
}
.sm-models {
  padding-left: var(--space-4);
}
.sm-model-row + .sm-model-row {
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
}
.sm-model-head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 10px 0;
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
  max-width: 560px;
  display: flex;
  flex-direction: column;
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
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-provider,
.sm-follow-hint,
.sm-second,
.sm-meta {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
}
.sm-provider,
.sm-follow-hint,
.sm-second {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-provider,
.sm-follow-hint,
.sm-meta {
  color: var(--color-text-faint);
}
.sm-provider {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
}
.sm-provider-badge {
  flex: none;
}
.sm-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.sm-actions {
  display: flex;
  align-items: center;
  gap: var(--space-05);
}
.sm-effort {
  flex: none;
}
.sm-meta {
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
  text-decoration: underline;
  text-underline-offset: 2px;
}
.sm-second:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
  border-radius: var(--radius-xs);
}
.sm-second.is-empty {
  color: var(--color-text-faint);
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
.sm-models-toggle {
  display: flex;
  padding: 10px 0;
}
.sm-rule-block.has-body :deep(.settings-row) {
  padding-bottom: var(--space-2);
}
.sm-rule-trigger {
  font-size: var(--text-base);
  line-height: 20px;
}
.sm-rule-body {
  display: flow-root;
  padding: 0 0 var(--space-3);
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
  background: linear-gradient(transparent, var(--color-bg));
  pointer-events: none;
}
.sm-rule-saved-text.is-expanded {
  max-height: none;
  overflow: visible;
}
.sm-rule-toggle {
  margin-top: var(--space-1-5);
}
@media (max-width: 640px) {
  .sm-line1 {
    flex-wrap: wrap;
  }
}
</style>
