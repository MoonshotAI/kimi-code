<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppMcpServerTestResult } from '@moonshot-ai/app-core/api';
import {
  Button,
  Dialog,
  Field,
  Icon,
  Input,
  RadioCardGroup,
  SegmentedControl,
  Switch,
  Textarea,
} from '@moonshot-ai/app-ui';
import {
  buildConfigFromForm,
  formValuesFromServer,
  parseCommandLine,
  type McpServerFormValues,
  type McpServerView,
} from './mcpModel';

const props = defineProps<{
  open: boolean;
  editing?: McpServerView | null;
  hasWorkspace?: boolean;
  saving?: boolean;
  error?: string | null;
  onTest: (values: McpServerFormValues) => Promise<AppMcpServerTestResult>;
}>();
const emit = defineEmits<{
  close: [];
  submit: [values: McpServerFormValues];
}>();

const { t } = useI18n();
const mode = ref<'form' | 'json'>('form');
const testState = ref<'idle' | 'testing' | 'done'>('idle');
const testResult = ref<AppMcpServerTestResult | null>(null);

const form = reactive<McpServerFormValues>({
  name: '',
  transport: 'stdio',
  commandLine: '',
  url: '',
  scope: 'user',
  envKey: '',
  envValue: '',
  deferred: true,
});

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    mode.value = 'form';
    testState.value = 'idle';
    testResult.value = null;
    Object.assign(form, formValuesFromServer(props.editing ?? undefined));
  },
  { immediate: true },
);

const jsonPreview = computed(() => {
  try {
    const config = buildConfigFromForm(form);
    const { enabled: _enabled, startupTimeoutMs: _s, toolTimeoutMs: _t, enabledTools: _et, disabledTools: _dt, ...entry } = config;
    return JSON.stringify({ mcpServers: { [form.name.trim() || 'server-name']: entry } }, null, 2);
  } catch {
    return '';
  }
});

const transportOptions = computed(() => [
  { value: 'stdio', label: t('settings.mcp.stdioLocal') },
  { value: 'http', label: 'HTTP' },
  { value: 'sse', label: 'SSE' },
]);

const scopeOptions = computed(() => [
  { value: 'user', label: t('settings.mcp.scopeGlobal'), description: '~/.kimi-code/mcp.json' },
  { value: 'workspace', label: t('settings.mcp.scopeProject'), description: `.kimi-code/mcp.json · ${t('settings.mcp.scopeProjectHint')}` },
]);

const canSubmit = computed(() => {
  if (!form.name.trim()) return false;
  if (form.transport === 'stdio') return parseCommandLine(form.commandLine).command !== '';
  return form.url.trim() !== '';
});

async function testConnection(): Promise<void> {
  if (!canSubmit.value || testState.value === 'testing') return;
  testState.value = 'testing';
  testResult.value = null;
  try {
    testResult.value = await props.onTest(form);
  } catch (error: unknown) {
    testResult.value = { success: false, output: error instanceof Error ? error.message : String(error) };
  } finally {
    testState.value = 'done';
  }
}

function submit(): void {
  if (!canSubmit.value || props.saving) return;
  emit('submit', { ...form });
}
</script>

<template>
  <Dialog
    :open="open"
    :title="editing ? t('settings.mcp.edit') : t('settings.mcp.add')"
    size="lg"
    panel-class="mcp-form-dialog"
    @close="emit('close')"
  >
    <form id="mcp-server-form" class="mcp-form" @submit.prevent="submit">
      <div class="mf-top">
        <SegmentedControl
          :model-value="form.transport"
          :options="transportOptions"
          size="sm"
          :disabled="!!editing"
          @update:model-value="form.transport = $event as McpServerFormValues['transport']"
        />
        <SegmentedControl
          :model-value="mode"
          :options="[
            { value: 'form', label: t('settings.mcp.formMode') },
            { value: 'json', label: t('settings.mcp.jsonMode') },
          ]"
          size="sm"
          @update:model-value="mode = $event as 'form' | 'json'"
        />
      </div>

      <template v-if="mode === 'form'">
        <Field :label="t('settings.mcp.nameLabel')">
          <Input v-model="form.name" size="sm" class="mono" :disabled="!!editing" placeholder="my-server" />
        </Field>

        <Field v-if="form.transport === 'stdio'" :label="t('settings.mcp.command')">
          <Input v-model="form.commandLine" size="sm" class="mono" placeholder="npx -y @example/mcp-server" />
        </Field>

        <Field v-else :label="t('settings.mcp.url')">
          <Input v-model="form.url" size="sm" class="mono" placeholder="https://example.com/mcp" />
        </Field>

        <div v-if="form.transport === 'stdio'" class="mf-env">
          <div class="mf-label">
            <span>{{ t('settings.mcp.env') }}</span>
            <span class="mf-opt">{{ t('settings.mcp.optional') }}</span>
          </div>
          <div class="mf-env-grid">
            <Input v-model="form.envKey" size="sm" class="mono" placeholder="API_KEY" :aria-label="t('settings.mcp.env')" />
            <Input v-model="form.envValue" size="sm" class="mono" placeholder="VALUE" aria-label="VALUE" />
          </div>
        </div>

        <Field v-if="!editing && hasWorkspace" :label="t('settings.mcp.scopeLabel')">
          <RadioCardGroup
            :model-value="form.scope"
            :options="scopeOptions"
            class="mf-scopes"
            @update:model-value="form.scope = $event as 'user' | 'workspace'"
          />
        </Field>

        <div class="mf-toggles">
          <div class="mf-toggle-row">
            <span class="mf-toggle-name">{{ t('settings.mcp.deferredLabel') }}</span>
            <Switch v-model="form.deferred" :label="t('settings.mcp.deferredLabel')" />
          </div>
        </div>

        <p v-if="error || (testResult && !testResult.success)" class="mf-error" role="alert">
          {{ error ?? testResult?.output }}
        </p>
      </template>

      <template v-else>
        <Field :label="`MCP JSON · ${form.scope === 'workspace' ? '.kimi-code/mcp.json' : '~/.kimi-code/mcp.json'}`">
          <Textarea :model-value="jsonPreview" class="mono" :rows="11" :resize="false" readonly />
        </Field>
      </template>
    </form>

    <template #foot>
      <div class="mf-foot-left">
        <Button type="button" variant="ghost" size="sm" :loading="testState === 'testing'" :disabled="!canSubmit" @click="testConnection">
          <Icon v-if="testResult?.success" name="circle-check-filled" size="sm" class="mf-ok" />
          {{ testResult?.success ? t('settings.mcp.testOk', { count: testResult.tools?.length ?? 0 }) : t('settings.mcp.testConnection') }}
        </Button>
      </div>
      <Button variant="secondary" size="sm" :disabled="saving" @click="emit('close')">{{ t('common.cancel') }}</Button>
      <Button variant="primary" size="sm" type="submit" form="mcp-server-form" :loading="saving" :disabled="!canSubmit">
        {{ editing ? t('settings.mcp.saveEdit') : t('settings.mcp.save') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.mcp-form { display: flex; flex-direction: column; gap: var(--space-4); padding-top: var(--space-1); }
.mf-top { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.mono { font-family: var(--font-mono); }
.mcp-form :deep(.ui-input.mono),
.mcp-form :deep(.ui-textarea.mono) { font-family: var(--font-mono); font-size: var(--text-xs); }
.mf-env { display: flex; flex-direction: column; gap: 6px; }
.mf-label { font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--color-text-muted); display: flex; gap: 6px; align-items: baseline; }
.mf-opt { font-size: var(--text-xs); font-weight: var(--weight-regular); color: var(--color-text-faint); }
.mf-env-grid { display: grid; grid-template-columns: 0.9fr 1.1fr; gap: var(--space-2); }
:deep(.ui-radio-cards.mf-scopes) { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-2); }
.mf-toggles { display: flex; flex-direction: column; padding: 0 var(--space-3); border-radius: var(--radius-md); background: var(--color-surface); }
.mf-toggle-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding: 10px 0; }
.mf-toggle-name { font-size: var(--text-sm); color: var(--color-text); font-weight: var(--weight-option-label); }
.mf-error { margin: 0; font-size: var(--text-xs); color: var(--color-danger); line-height: 1.5; overflow-wrap: anywhere; }
.mf-foot-left { margin-right: auto; }
.mf-ok { color: var(--color-success); }

.mcp-form :deep(.ui-switch.is-on) { background: var(--color-text); border-color: var(--color-text); }
.mcp-form :deep(.ui-switch.is-on .ui-switch__thumb) { background: var(--color-surface-raised); }
</style>
