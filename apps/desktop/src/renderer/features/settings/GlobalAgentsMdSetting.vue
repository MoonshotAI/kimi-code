<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from '../../client/client';
import { resolveLocalPath } from '../../core/lib';
import { useConfirmDialog, useHostTextFiles } from '../../client/composables';
import { Button, Icon, Textarea } from '../../ui';
import SettingsSubpage from './SettingsSubpage.vue';
import { BlockState, InlineNotice, SettingsRow, SettingsSection } from './ui';
import { useSettingsSubpage } from './useSettingsSubpage';

const emit = defineEmits<{
  openChange: [open: boolean];
  dirtyChange: [dirty: boolean];
}>();

const { t } = useI18n();
const { loadServerHome, readHostTextFile, writeHostTextFile } = useHostTextFiles();
const { confirm } = useConfirmDialog();
const page = useSettingsSubpage<'globalAgentsMd'>();
const open = computed(() => page.page.value !== null);
const draft = ref('');
const savedContent = ref('');
const filePath = ref('');
const revision = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const loadError = ref('');
const saveError = ref('');
let operationGeneration = 0;
let lineEnding = '\n';

const dirty = computed(() => !loading.value && loadError.value === '' && draft.value !== savedContent.value);
const showCreateHint = computed(
  () => !dirty.value && revision.value === null && !loading.value && loadError.value === '',
);

watch(open, (value) => emit('openChange', value), { immediate: true });
watch(dirty, (value) => emit('dirtyChange', value), { immediate: true });

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function confirmDiscard(): Promise<boolean> {
  if (!dirty.value) return true;
  return await confirm({
    title: t('settings.globalAgentsMdDiscardTitle'),
    message: t('settings.globalAgentsMdDiscardMessage'),
    confirmLabel: t('settings.globalAgentsMdDiscardConfirm'),
    cancelLabel: t('common.cancel'),
    variant: 'danger',
  });
}

function reset(): void {
  operationGeneration++;
  page.reset();
  draft.value = '';
  savedContent.value = '';
  filePath.value = '';
  revision.value = null;
  loading.value = false;
  saving.value = false;
  loadError.value = '';
  saveError.value = '';
}

async function load(): Promise<void> {
  const generation = ++operationGeneration;
  loading.value = true;
  saving.value = false;
  loadError.value = '';
  saveError.value = '';
  try {
    const home = await loadServerHome();
    if (generation !== operationGeneration) return;
    const result = await readHostTextFile(resolveLocalPath(home, 'AGENTS.md'));
    if (generation !== operationGeneration) return;
    lineEnding = /\r\n|\r|\n/.exec(result.content)?.[0] ?? '\n';
    draft.value = result.content.replaceAll(/\r\n?/g, '\n');
    savedContent.value = draft.value;
    filePath.value = result.path;
    revision.value = result.revision;
  } catch (error) {
    if (generation === operationGeneration) loadError.value = errorMessage(error);
  } finally {
    if (generation === operationGeneration) loading.value = false;
  }
}

function openPage(origin?: EventTarget | null): void {
  page.open('globalAgentsMd', origin);
  void load();
}

async function onBack(): Promise<void> {
  if (saving.value || !(await confirmDiscard())) return;
  operationGeneration++;
  page.back();
  draft.value = '';
  savedContent.value = '';
}

function onDraftChange(value: string): void {
  draft.value = value;
  saveError.value = '';
}

async function onSave(): Promise<void> {
  if (!dirty.value || saving.value) return;
  const generation = operationGeneration;
  const content = draft.value;
  saving.value = true;
  saveError.value = '';
  try {
    const fileContent = lineEnding === '\n' ? content : content.replaceAll('\n', lineEnding);
    const result = await writeHostTextFile(filePath.value, fileContent, revision.value);
    if (generation !== operationGeneration) return;
    savedContent.value = content;
    revision.value = result.revision;
    if (draft.value === content) {
      toast({ layout: 'bar', mode: 'replace', variant: 'success', title: t('settings.globalAgentsMdSaved') });
    }
  } catch (error) {
    if (generation === operationGeneration) saveError.value = errorMessage(error);
  } finally {
    if (generation === operationGeneration) saving.value = false;
  }
}

onUnmounted(() => {
  operationGeneration++;
  emit('openChange', false);
  emit('dirtyChange', false);
});

defineExpose({ confirmDiscard, reset });
</script>

<template>
  <SettingsSection v-if="!open" :title="t('settings.customInstructionsSection')">
    <SettingsRow
      variant="two-line"
      interactive
      :label="t('settings.globalAgentsMdTitle')"
      :description="t('settings.globalAgentsMdHint')"
      data-settings-subpage-origin="globalAgentsMd"
      @click="openPage($event.currentTarget)"
    >
      <template #trail>
        <Icon name="chevron-right" size="md" class="global-agents-md-chevron" />
      </template>
    </SettingsRow>
  </SettingsSection>

  <SettingsSubpage
    v-else
    :parent-title="t('settings.tabs.agent')"
    :title="t('settings.globalAgentsMdTitle')"
    :description="t('settings.globalAgentsMdDescription')"
    @back="onBack"
  >
    <div v-if="loading" role="status" :aria-label="t('settings.globalAgentsMdLoading')">
      <BlockState state="loading" />
    </div>
    <div v-else-if="loadError" role="alert">
      <BlockState
        state="error"
        :title="t('settings.globalAgentsMdLoadFailed')"
        :hint="loadError"
        :retry-label="t('settings.globalAgentsMdRetry')"
        @retry="load"
      />
    </div>
    <div v-else class="global-agents-md-body">
      <Textarea
        :model-value="draft"
        class="global-agents-md-editor"
        :resize="false"
        :aria-label="t('settings.globalAgentsMdTitle')"
        :placeholder="t('settings.globalAgentsMdPlaceholder')"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        @update:model-value="onDraftChange"
      />
      <div class="global-agents-md-footer">
        <div class="global-agents-md-footer-status">
          <InlineNotice v-if="saveError" tone="error" role="alert" data-tone="error">
            {{ t('settings.globalAgentsMdSaveFailed') }}
            <span class="global-agents-md-error-detail">{{ saveError }}</span>
          </InlineNotice>
          <InlineNotice v-else-if="dirty" tone="warning" data-tone="warning">
            {{ t('settings.globalAgentsMdUnsaved') }}
          </InlineNotice>
          <span v-else-if="showCreateHint" class="global-agents-md-status" role="status">
            {{ t('settings.globalAgentsMdCreateHint') }}
          </span>
        </div>
        <Button variant="primary" :disabled="!dirty || saving" @click="onSave">
          {{ t('settings.globalAgentsMdSave') }}
        </Button>
      </div>
    </div>
  </SettingsSubpage>
</template>

<style scoped>
.global-agents-md-chevron {
  color: var(--color-text-faint);
}
.global-agents-md-body .global-agents-md-editor {
  height: 300px;
  min-height: 300px;
  max-height: 300px;
  padding: var(--space-3) var(--space-4);
  overflow-y: auto;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  line-height: 20px;
  tab-size: 2;
}
.global-agents-md-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--space-8);
  margin-top: var(--space-3);
}
.global-agents-md-footer-status {
  flex: 1;
  min-width: 0;
}
.global-agents-md-error-detail {
  display: block;
  overflow-wrap: anywhere;
}
.global-agents-md-status {
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
