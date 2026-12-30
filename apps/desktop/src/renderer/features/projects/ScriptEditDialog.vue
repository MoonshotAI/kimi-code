<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Textarea } from '../../ui';
import type { AppProjectScriptKind } from '../../core/api';
import { projectWorktreesStore } from '../../client/stores';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const TEMPLATE = '#!/bin/sh\nset -e\n';

const props = defineProps<{ projectId: string; kind: AppProjectScriptKind }>();
const emit = defineEmits<{ close: []; done: [] }>();

const { t } = useI18n();
const store = projectWorktreesStore();
const latest = computed(() => store.scriptsById[props.projectId]?.find((script) => script.kind === props.kind));
const seen = ref(latest.value?.sha256);
const text = ref(latest.value === undefined || latest.value.status === 'none' ? TEMPLATE : latest.value.content);
const changed = ref(false);
const saving = ref(false);
const problem = ref('');

async function save(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  problem.value = '';
  const content = text.value.trim() === '' ? '' : text.value;
  try {
    await projectWorktreeActions().loadScripts(props.projectId);
    if (latest.value?.sha256 !== seen.value) {
      seen.value = latest.value?.sha256;
      changed.value = true;
      return;
    }
    const saved = await projectWorktreeActions().saveScript(props.projectId, props.kind, content);
    seen.value = saved.sha256;
    if (saved.status === 'needs_review') {
      if (saved.content !== content || saved.sha256 === undefined) {
        changed.value = true;
        return;
      }
      await projectWorktreeActions().approveScript(props.projectId, props.kind, saved.sha256);
    }
    emit('done');
    emit('close');
  } catch (error) {
    problem.value = t('projectWorktrees.scripts.saveFailed', { detail: error instanceof Error ? error.message : String(error) });
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog
    :open="true"
    :title="t(`projectWorktrees.scripts.${kind}Title`)"
    size="lg"
    :close-on-esc="!saving"
    :close-on-overlay="false"
    initial-focus="textarea"
    @close="emit('close')"
  >
    <Textarea
      v-model="text"
      class="script"
      spellcheck="false"
      :readonly="saving"
      :resize="false"
      :aria-label="t('projectWorktrees.scripts.text')"
    />
    <p v-if="changed" class="ps-para changed" role="alert">{{ t('projectWorktrees.scripts.changedWhileEditing') }}</p>
    <p class="ps-para is-muted">{{ t('projectWorktrees.scripts.saveApproves') }}</p>
    <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    <template #foot>
      <Button variant="secondary" :disabled="saving" @click="emit('close')">{{ t('projectWorktrees.cancel') }}</Button>
      <Button data-action="save" :loading="saving" @click="save">{{ t('projectWorktrees.save') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.script { display: block; height: 300px; font-family: var(--font-mono); font-variant-ligatures: none; font-size: 12.5px; line-height: 21px; }
.changed { color: var(--color-warning); }
.problem { margin-top: var(--space-3); }
</style>
