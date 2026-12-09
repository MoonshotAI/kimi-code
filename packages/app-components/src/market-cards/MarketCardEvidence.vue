<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type { AppMarketCardRun, AppMarketArtifactKind } from '@moonshot-ai/app-core/api';
import type { FileData } from '@moonshot-ai/app-core/client/types';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import FilePreview from '../FilePreview.vue';

const props = defineProps<{
  cardId: string; runId: string; mode: 'evidence' | 'attempt' | 'table';
  getRun: (cardId: string, runId: string, signal?: AbortSignal) => Promise<AppMarketCardRun>;
  readArtifact: (cardId: string, runId: string, kind: AppMarketArtifactKind, signal?: AbortSignal) => Promise<Blob>;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useKimiI18n();
const run = shallowRef<AppMarketCardRun>();
const file = shallowRef<FileData>();
const blob = shallowRef<Blob>();
const artifactText = ref('');
const error = ref('');
const loading = ref(false);
const artifact = ref<'raw' | 'response'>();
const selection = computed(() => [props.cardId, props.runId, props.mode, artifact.value] as const);
watch(selection, async ([cardId, runId, mode, kind], _, onCleanup) => {
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => controller.abort());
  error.value = '';
  artifactText.value = '';
  file.value = undefined;
  blob.value = undefined;
  run.value = undefined;
  loading.value = true;
  try {
    if (mode === 'table') {
      const data = await props.readArtifact(cardId, runId, 'table', signal);
      const content = await data.text();
      if (signal.aborted) return;
      blob.value = data;
      file.value = { path: 'table.csv', content, encoding: 'utf-8', mime: 'text/csv', isBinary: false, size: data.size };
    } else {
      const record = await props.getRun(cardId, runId, signal);
      if (signal.aborted) return;
      run.value = record;
      if (kind) {
        const text = await (await props.readArtifact(cardId, runId, kind, signal)).text();
        if (!signal.aborted) artifactText.value = text;
      }
    }
  } catch (cause) {
    if (!signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}, { immediate: true });
</script>
<template>
  <section class="evidence" @keydown.esc.stop.prevent="emit('close')">
    <header><h2>{{ t('workspace.market.' + mode) }}</h2><button autofocus @click="emit('close')">{{ t('workspace.market.close') }}</button></header>
    <p v-if="error && mode !== 'table'" role="alert">{{ error }}</p>
    <FilePreview v-if="mode === 'table'" :file="file ?? null" :loading="loading" :document-blob="blob" :error="error" :external-actions="false" />
    <template v-else>
      <p v-if="loading">{{ t('workspace.market.loading') }}</p>
      <template v-if="run"><p>{{ t('workspace.market.' + run.state) }} · {{ run.requestedDate }}</p>
        <dl>
          <dt>{{ t('workspace.market.runId') }}</dt><dd>{{ run.runId }}</dd>
          <dt>{{ t('workspace.market.started') }}</dt><dd>{{ run.startedAt }}</dd>
          <template v-if="run.finishedAt"><dt>{{ t('workspace.market.finished') }}</dt><dd>{{ run.finishedAt }}</dd></template>
          <template v-if="run.pluginToolCallId"><dt>{{ t('workspace.market.toolId') }}</dt><dd>{{ run.pluginToolCallId }}</dd></template>
          <template v-if="run.providerRequestId"><dt>{{ t('workspace.market.requestId') }}</dt><dd>{{ run.providerRequestId }}</dd></template>
        </dl>
        <h3>{{ t('workspace.market.parameters') }}</h3>
        <pre>{{ JSON.stringify(run.queryParameters, null, 2) }}</pre><p v-if="run.error">{{ run.error }}</p>
        <div class="artifact-actions"><button @click="artifact = 'raw'">{{ t('workspace.market.raw') }}</button> <button @click="artifact = 'response'">{{ t('workspace.market.response') }}</button></div>
        <pre v-if="artifactText">{{ artifactText }}</pre>
      </template>
    </template>
  </section>
</template>
<style scoped>
.evidence { display: flex; flex-direction: column; gap: var(--space-3); min-height: 50vh; }
header { display: flex; justify-content: space-between; align-items: center; }
h2 { font-size: var(--text-2xl); font-weight: 650; }
h3 { font-size: var(--text-base); font-weight: 600; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--space-2) var(--space-4); }
dt { color: var(--color-text-muted); }
pre { padding: var(--space-3); border-radius: 6px; background: var(--color-surface); }
button { border: 1px solid var(--color-line); background: var(--color-bg); color: inherit; border-radius: 6px; padding: var(--space-2) var(--space-3); font: inherit; cursor: pointer; }
.artifact-actions { display: flex; gap: var(--space-2); }
pre, dd { overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
