<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Select, Textarea, Tooltip } from '@moonshot-ai/app-ui';
import type { AppConfig, SecondaryModelConfigPatch } from '@moonshot-ai/app-core/api';
import {
  buildSecondaryModelConfig,
  defaultThinkingLevelFor,
  effortLabel,
  modelThinkingAvailability,
  providerDisplayName,
  readSecondaryModelSelection,
  segmentsFor,
  toSecondaryModelConfigPatch,
  type ModelThinkingInfo,
  type SecondaryModelSelectionItem,
} from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import SecondaryModelPicker, { type SecondaryModelGroup } from './SecondaryModelPicker.vue';

const props = defineProps<{
  config?: AppConfig['secondaryModel'];
  defaultModel?: string;
  groups: SecondaryModelGroup[];
  modelInfoById: Record<string, ModelThinkingInfo>;
}>();

const emit = defineEmits<{
  update: [patch: SecondaryModelConfigPatch | null];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const providerCatalog = modelsStore();

const followMain = ref(true);
const allProviders = ref<string[]>([]);
const items = ref<SecondaryModelSelectionItem[]>([]);
const rule = ref('');

const editingDescAlias = ref<string | null>(null);
const descDraft = ref('');
let descEditOriginal = '';
const sectionRef = ref<HTMLElement | null>(null);
const pickerRef = ref<InstanceType<typeof SecondaryModelPicker> | null>(null);

const ruleEditing = ref(false);
const ruleDraft = ref('');
let ruleEditOriginal = '';
const ruleExpanded = ref(false);
const ruleClamped = ref(false);
const ruleTextareaRef = ref<InstanceType<typeof Textarea> | null>(null);
const ruleSavedTextRef = ref<HTMLElement | null>(null);

const descTruncated = ref<Record<string, boolean>>({});

let lastEmitted: { value: AppConfig['secondaryModel']; sig: string } | null = null;
let ruleResizeObserver: ResizeObserver | undefined;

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
const mainModelLabel = computed(() =>
  props.defaultModel ? optionLabel(props.defaultModel) : t('settings.noDefaultModel'),
);

const candidateCount = computed(() => {
  if (!followMain.value) return items.value.length;
  const listedMain =
    props.defaultModel === undefined
      ? undefined
      : items.value.find((item) => item.alias === props.defaultModel);
  const collapsesWithMain =
    listedMain !== undefined &&
    (!listedMain.effort ||
      listedMain.effort === defaultThinkingLevelFor(props.modelInfoById[listedMain.alias]));
  return items.value.length + (collapsesWithMain ? 0 : 1);
});

const ruleApplicable = computed(() => candidateCount.value >= 2);

const summaryText = computed(() => {
  if (followMain.value && items.value.length === 0) return t('settings.secondaryModelFollowMain');
  if (followMain.value) {
    return t('settings.secondaryModelFollowPlusCount', { count: items.value.length });
  }
  if (items.value.length === 1) return optionLabel(items.value[0]!.alias);
  if (items.value.length === 0 && allProviders.value.length > 0) {
    if (allProviders.value.length === 1) {
      return t('settings.secondaryModelEmptyProviderSummary', {
        provider: providerDisplayName(allProviders.value[0]!, t, providerCatalog.providers),
      });
    }
    return t('settings.secondaryModelEmptyProvidersSummary', { count: allProviders.value.length });
  }
  return t('settings.secondaryModelSelectedCount', { count: items.value.length });
});

const candidatesHint = computed(() => {
  if (followMain.value && items.value.length === 0) return t('settings.secondaryModelHintFollowOnly');
  if (candidateCount.value === 0) return t('settings.secondaryModelHintEmptyProvider');
  if (!followMain.value && items.value.length === 1 && allProviders.value.length === 0) {
    return t('settings.secondaryModelHintFixedSingle', { model: optionLabel(items.value[0]!.alias) });
  }
  return t('settings.secondaryModelHintMulti');
});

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
    ruleEditing.value = false;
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
}

function syncFromConfig(next: AppConfig['secondaryModel']): void {
  if (lastEmitted !== null) {
    if (signatureOf(next) !== lastEmitted.sig) return;
    lastEmitted = null;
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
    if (remainingItems.length === 0 && remainingProviders.length === 0) {
      await confirmAndResetPool();
      return;
    }
    if (hasGroupDescription(groupIds)) {
      pickerRef.value?.close();
      const confirmed = await confirm({
        title: t('settings.secondaryModelClearProviderTitle', {
          provider: providerDisplayName(provider, t, providerCatalog.providers),
        }),
        message: t('settings.secondaryModelClearProviderMessage'),
        confirmLabel: t('settings.secondaryModelRemove'),
        cancelLabel: t('common.cancel'),
        variant: 'danger',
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
    if (group) {
      const groupIds = new Set(group.options.map((option) => option.id));
      const existing = new Set(items.value.map((item) => item.alias));
      const added = group.options
        .filter((option) => !existing.has(option.id))
        .map((option) => ({ alias: option.id, description: '', effort: '', providerLocked: true }));
      items.value = [
        ...items.value.map((item) =>
          groupIds.has(item.alias) ? { ...item, providerLocked: true } : item,
        ),
        ...added,
      ];
    }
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

function hasGroupDescription(groupIds: ReadonlySet<string>): boolean {
  return (
    items.value.some((item) => groupIds.has(item.alias) && item.description.trim().length > 0) ||
    (editingDescAlias.value !== null &&
      groupIds.has(editingDescAlias.value) &&
      descDraft.value.trim().length > 0)
  );
}

function hasUnsavedOrSavedMetadata(): boolean {
  return (
    items.value.some((item) => item.description.trim().length > 0) ||
    rule.value.trim().length > 0 ||
    (editingDescAlias.value !== null && descDraft.value.trim().length > 0) ||
    (ruleEditing.value && ruleDraft.value.trim().length > 0)
  );
}

async function confirmAndResetPool(): Promise<void> {
  if (hasUnsavedOrSavedMetadata()) {
    pickerRef.value?.close();
    const confirmed = await confirm({
      title: t('settings.secondaryModelClearPoolTitle'),
      message: t('settings.secondaryModelClearPoolMessage'),
      confirmLabel: t('settings.secondaryModelClearPoolConfirm'),
      cancelLabel: t('common.cancel'),
      variant: 'primary',
    });
    if (!confirmed) return;
  }
  editingDescAlias.value = null;
  ruleEditing.value = false;
  ruleExpanded.value = false;
  followMain.value = true;
  allProviders.value = [];
  items.value = [];
  rule.value = '';
  emitConfig(null);
}

async function removeModel(alias: string): Promise<void> {
  if (items.value.find((item) => item.alias === alias)?.providerLocked === true) return;
  if (
    allProviders.value.length === 0 &&
    items.value.length === 1 &&
    items.value[0]!.alias === alias
  ) {
    await confirmAndResetPool();
    return;
  }
  if (editingDescAlias.value === alias) editingDescAlias.value = null;
  items.value = items.value.filter((item) => item.alias !== alias);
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
  if (!item) return;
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

function saveDesc(): void {
  const alias = editingDescAlias.value;
  if (alias === null) return;
  const description = descDraft.value.trim();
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
  ruleEditOriginal = rule.value;
  ruleDraft.value = draft;
  ruleEditing.value = true;
  void nextTick(() => ruleTextareaRef.value?.el?.focus());
}

function cancelRuleEdit(): void {
  ruleEditing.value = false;
}

function saveRule(): void {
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
});
</script>

<template>
  <section ref="sectionRef" class="sec">
    <h3 class="sec-title">{{ t('settings.secondaryModelSection') }}</h3>

    <div class="settings-group">
      <div class="row sm-candidates-row">
        <span class="rlabel">
          {{ t('settings.secondaryModelCandidates') }}
          <span class="hint">{{ candidatesHint }}</span>
        </span>
        <div v-if="groups.length > 0" class="select-wrap">
          <SecondaryModelPicker
            ref="pickerRef"
            :summary="summaryText"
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

      <div v-if="items.length > 0" class="sm-model-list">
        <div v-if="followMain" class="sm-model-row">
          <div class="sm-model-head">
            <div class="sm-line1">
              <div class="sm-title">
                <span class="sm-name">{{ t('settings.secondaryModelFollowMain') }}</span>
                <span class="sm-provider">
                  {{ t('settings.secondaryModelFollowCurrent', { model: mainModelLabel }) }}
                </span>
              </div>
              <div class="sm-controls">
                <span class="hint sm-follow-tag">{{ t('settings.secondaryModelFollowSession') }}</span>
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
            <div class="sm-second is-static">{{ t('settings.secondaryModelFollowRowHint') }}</div>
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
              </div>
              <div v-if="editingDescAlias !== item.alias" class="sm-controls">
                <div v-if="supportsThinking(item.alias)" class="sm-effort">
                  <Select
                    size="sm"
                    :model-value="effectiveEffort(item.alias)"
                    :options="effortOptionsFor(item.alias)"
                    :aria-label="`${optionLabel(item.alias)} ${t('settings.secondaryModelEffort')}`"
                    @update:model-value="onEffortChange(item.alias, $event)"
                  />
                </div>
                <span v-else class="hint sm-no-thinking">{{ t('settings.secondaryModelNoThinking') }}</span>
                <IconButton
                  size="sm"
                  :label="t('settings.secondaryModelEditDescription')"
                  :tooltip="t('settings.secondaryModelEditDescription')"
                  @click="startEditDesc(item.alias)"
                >
                  <Icon name="pencil" size="sm" />
                </IconButton>
                <IconButton
                  class="sm-remove"
                  :class="{ 'is-unavailable': item.providerLocked === true }"
                  size="sm"
                  tone="danger"
                  :label="t('settings.secondaryModelRemove')"
                  :tooltip="
                    item.providerLocked
                      ? t('settings.secondaryModelProviderLocked')
                      : t('settings.secondaryModelRemove')
                  "
                  :aria-disabled="item.providerLocked === true"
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
          </div>
          <div v-if="editingDescAlias === item.alias" class="sm-edit">
            <Textarea
              v-model="descDraft"
              class="sm-desc-ta"
              size="sm"
              :rows="1"
              :autosize="true"
              :placeholder="t('settings.secondaryModelDescriptionPlaceholder')"
              :aria-label="t('settings.secondaryModelEditDescription')"
              @keydown.esc.stop="cancelEditDesc"
            />
            <div class="sm-btn-group">
              <Button variant="secondary" size="sm" @click="cancelEditDesc">
                {{ t('common.cancel') }}
              </Button>
              <Button variant="primary" size="sm" @click="saveDesc">
                {{ t('settings.secondaryModelSave') }}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="settings-group sm-rule-card">
      <div class="row" :class="{ 'is-muted': !ruleApplicable }">
        <span class="rlabel">
          {{ t('settings.secondaryModelRuleLabel') }}
          <span v-if="!ruleApplicable" class="hint">
            {{ !followOnly && candidateCount === 1 ? t('settings.secondaryModelRuleHintSingle') : t('settings.secondaryModelRuleHintFollowOnly') }}
          </span>
          <span v-else-if="ruleEditing || !rule" class="hint">{{ t('settings.secondaryModelRuleHint') }}</span>
        </span>
        <Button
          v-if="ruleApplicable && !ruleEditing"
          variant="secondary"
          size="sm"
          @click="openRuleEditor(rule)"
        >
          {{ rule ? t('settings.secondaryModelRuleEdit') : t('settings.secondaryModelRuleAdd') }}
        </Button>
      </div>

      <div v-if="ruleApplicable && ruleEditing" class="sm-rule-body">
        <Textarea
          ref="ruleTextareaRef"
          v-model="ruleDraft"
          class="sm-rule-ta"
          size="sm"
          :rows="3"
          :autosize="true"
          :placeholder="t('settings.secondaryModelRulePlaceholder')"
          :aria-label="t('settings.secondaryModelRuleLabel')"
          @keydown.esc.stop="cancelRuleEdit"
        />
        <div class="sm-rule-foot">
          <div class="sm-btn-group">
            <Button variant="secondary" size="sm" @click="cancelRuleEdit">
              {{ t('common.cancel') }}
            </Button>
            <Button variant="primary" size="sm" @click="saveRule">
              {{ t('settings.secondaryModelSave') }}
            </Button>
          </div>
        </div>
      </div>

      <div v-else-if="rule" class="sm-rule-body" :class="{ 'is-muted': !ruleApplicable }">
        <div class="sm-rule-saved-wrap" :class="{ 'is-clamped': ruleClamped && !ruleExpanded }">
          <div ref="ruleSavedTextRef" class="sm-rule-saved-text" :class="{ 'is-expanded': ruleExpanded }">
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
.hint {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: var(--leading-normal);
  color: var(--color-text-faint);
}
.sm-candidates-row {
  flex-wrap: wrap;
}
.sm-model-list {
  max-height: min(320px, 40vh);
  overflow-y: auto;
  overscroll-behavior: auto;
  border-top: var(--p-hairline) solid var(--color-line);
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
.sm-model-row.is-editing .sm-model-head {
  padding-bottom: 0;
}
.sm-line1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 28px;
}
.sm-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.sm-name {
  flex: none;
  max-width: 100%;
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
  flex: none;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
  white-space: nowrap;
}
.sm-provider::before {
  content: '·';
  margin-right: 6px;
  opacity: 0.65;
}
.sm-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}
.sm-effort {
  width: 96px;
  flex: none;
}
.sm-follow-tag,
.sm-no-thinking {
  padding: 0 var(--space-1);
  white-space: nowrap;
}
.sm-remove.is-unavailable,
.sm-remove.is-unavailable:hover {
  opacity: 0.5;
  cursor: not-allowed;
  background: transparent;
  color: var(--color-text-muted);
}
.sm-second {
  align-self: flex-start;
  min-width: 0;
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
.sm-second.is-static,
.sm-second.is-static:hover {
  cursor: default;
  color: var(--color-text-faint);
}
.sm-edit {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
.sm-desc-ta {
  flex: 1;
  min-width: 0;
  min-height: 30px;
  max-height: 106px;
  padding: 5px 10px;
  font-size: var(--text-sm);
  line-height: 19px;
  border-radius: var(--radius-sm);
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
.sm-rule-ta {
  min-height: 72px;
  max-height: 180px;
  padding: var(--space-2) 10px;
  font-size: var(--text-sm);
  line-height: 20px;
}
.sm-rule-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-top: var(--space-2);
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
  .sm-edit {
    flex-direction: column;
    align-items: stretch;
  }
  .sm-btn-group {
    justify-content: flex-end;
  }
}
</style>
