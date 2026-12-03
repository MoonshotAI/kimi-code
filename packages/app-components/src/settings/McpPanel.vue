<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  AppMcpManagedServer,
  AppMcpServerCreateInput,
  AppMcpServerInspection,
} from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { Banner, Badge, Button, EmptyState, Field, Input, Select, Spinner } from '@moonshot-ai/app-ui';

const formatErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const props = defineProps<{
  cwd?: string;
}>();

const { t } = useI18n();

const servers = ref<AppMcpManagedServer[]>([]);
const inspections = ref<Record<string, AppMcpServerInspection>>({});
const loading = ref(false);
const inspecting = ref(false);
const errorText = ref<string | null>(null);
const feedback = ref<{ severity: 'info' | 'success' | 'warning'; text: string } | null>(null);

const formOpen = ref(false);
const editingName = ref<string | null>(null);
const saving = ref(false);
const busyServer = ref<string | null>(null);

const formName = ref('');
const formTransport = ref<'stdio' | 'http' | 'sse'>('stdio');
const formCommand = ref('');
const formArgs = ref('');
const formUrl = ref('');

const transportOptions = [
  { value: 'stdio', label: 'stdio' },
  { value: 'http', label: 'http' },
  { value: 'sse', label: 'sse' },
];

const canSave = computed(() => {
  if (saving.value || !formName.value.trim()) return false;
  if (formTransport.value === 'stdio') return formCommand.value.trim().length > 0;
  return formUrl.value.trim().length > 0;
});

async function refresh(): Promise<void> {
  loading.value = true;
  errorText.value = null;
  try {
    servers.value = await getKimiWebApi().listMcpServers(props.cwd);
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function inspectAll(): Promise<void> {
  inspecting.value = true;
  errorText.value = null;
  try {
    const list = await getKimiWebApi().inspectMcpServers({ cwd: props.cwd });
    const next: Record<string, AppMcpServerInspection> = {};
    for (const item of list) {
      next[item.runtimeName] = item;
      next[item.locator.source === 'global' ? item.locator.name : item.locator.serverName] = item;
    }
    inspections.value = next;
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    inspecting.value = false;
  }
}

function openCreate(): void {
  editingName.value = null;
  formName.value = '';
  formTransport.value = 'stdio';
  formCommand.value = '';
  formArgs.value = '';
  formUrl.value = '';
  formOpen.value = true;
}

function openEdit(server: AppMcpManagedServer): void {
  const cfg = server.config as Record<string, unknown>;
  editingName.value = server.name;
  formName.value = server.name;
  const transport = cfg['transport'];
  formTransport.value = transport === 'http' || transport === 'sse' ? transport : 'stdio';
  formCommand.value = typeof cfg['command'] === 'string' ? cfg['command'] : '';
  formArgs.value = Array.isArray(cfg['args']) ? cfg['args'].filter((v) => typeof v === 'string').join(' ') : '';
  formUrl.value = typeof cfg['url'] === 'string' ? cfg['url'] : '';
  formOpen.value = true;
}

function closeForm(): void {
  formOpen.value = false;
  editingName.value = null;
}

function buildPayload(): AppMcpServerCreateInput {
  const name = formName.value.trim();
  if (formTransport.value === 'stdio') {
    const args = formArgs.value.trim() ? formArgs.value.trim().split(/\s+/) : [];
    return {
      name,
      transport: 'stdio',
      command: formCommand.value.trim(),
      args,
    };
  }
  return {
    name,
    transport: formTransport.value,
    url: formUrl.value.trim(),
  };
}

async function saveServer(): Promise<void> {
  if (!canSave.value) return;
  saving.value = true;
  errorText.value = null;
  try {
    const payload = buildPayload();
    if (editingName.value !== null) {
      const { name: _drop, ...update } = payload;
      void _drop;
      await getKimiWebApi().updateMcpServer(editingName.value, update, props.cwd);
    } else {
      await getKimiWebApi().addMcpServer(payload, props.cwd);
    }
    closeForm();
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    saving.value = false;
  }
}

async function testServer(name: string): Promise<void> {
  busyServer.value = name;
  feedback.value = null;
  try {
    const res = await getKimiWebApi().testMcpServer({ name, cwd: props.cwd });
    feedback.value = {
      severity: res.success ? 'success' : 'warning',
      text: res.output || (res.success ? t('settings.mcp.testPassed') : t('settings.mcp.testFailed')),
    };
  } catch (error) {
    feedback.value = { severity: 'warning', text: formatErrorMessage(error) };
  } finally {
    busyServer.value = null;
  }
}

async function removeServer(name: string): Promise<void> {
  busyServer.value = name;
  errorText.value = null;
  try {
    await getKimiWebApi().removeMcpServer(name, props.cwd);
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busyServer.value = null;
  }
}

async function authorizeServer(server: AppMcpManagedServer): Promise<void> {
  busyServer.value = server.name;
  feedback.value = null;
  try {
    const locator =
      server.source === 'plugin' && server.plugin
        ? { source: 'plugin' as const, pluginId: server.plugin.id, serverName: server.name }
        : { source: 'global' as const, name: server.name };
    const result = await getKimiWebApi().beginMcpAuth(locator, { cwd: props.cwd });
    if (result.status === 'already-authorized') {
      feedback.value = { severity: 'success', text: t('settings.plugins.authorized') };
      await inspectAll();
      return;
    }
    window.open(result.authorizationUrl, '_blank', 'noopener');
    await getKimiWebApi().completeMcpAuth({ flowId: result.flowId });
    await inspectAll();
  } catch (error) {
    feedback.value = { severity: 'warning', text: formatErrorMessage(error) };
  } finally {
    busyServer.value = null;
  }
}

async function resetAuth(server: AppMcpManagedServer): Promise<void> {
  busyServer.value = server.name;
  try {
    const locator =
      server.source === 'plugin' && server.plugin
        ? { source: 'plugin' as const, pluginId: server.plugin.id, serverName: server.name }
        : { source: 'global' as const, name: server.name };
    await getKimiWebApi().resetMcpAuth(locator, { cwd: props.cwd });
    await inspectAll();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busyServer.value = null;
  }
}

function serverSummary(server: AppMcpManagedServer): string {
  const cfg = server.config as Record<string, unknown>;
  const transport = typeof cfg['transport'] === 'string' ? cfg['transport'] : 'stdio';
  if (transport === 'stdio') {
    const cmd = typeof cfg['command'] === 'string' ? cfg['command'] : '';
    const args = Array.isArray(cfg['args']) ? cfg['args'].filter((v) => typeof v === 'string').join(' ') : '';
    return args ? `${cmd} ${args}` : cmd;
  }
  return typeof cfg['url'] === 'string' ? cfg['url'] : transport;
}

onMounted(() => {
  void refresh();
  void inspectAll();
});
</script>

<template>
  <div class="mcp-panel">
    <div class="mcp-panel__head">
      <div>
        <h3 class="mcp-panel__title">{{ t('settings.mcp.title') }}</h3>
        <p class="mcp-panel__subtitle">{{ t('settings.mcp.subtitle') }}</p>
      </div>
      <div class="mcp-panel__head-actions">
        <Button variant="secondary" size="sm" :disabled="inspecting" @click="inspectAll">
          {{ t('settings.mcp.inspectAll') }}
        </Button>
        <Button variant="secondary" size="sm" :disabled="loading" @click="refresh">
          {{ t('settings.mcp.refresh') }}
        </Button>
        <Button variant="primary" size="sm" @click="openCreate">
          {{ t('settings.mcp.addServer') }}
        </Button>
      </div>
    </div>

    <Banner v-if="errorText" variant="danger">{{ errorText }}</Banner>
    <Banner v-if="feedback" :variant="feedback.severity === 'success' ? 'info' : 'warning'">
      {{ feedback.text }}
    </Banner>

    <div v-if="formOpen" class="mcp-panel__form">
      <Field :label="t('settings.mcp.nameLabel')">
        <Input v-model="formName" :disabled="editingName !== null" :placeholder="t('settings.mcp.namePlaceholder')" />
      </Field>
      <Field :label="t('settings.mcp.transportLabel')">
        <Select v-model="formTransport" :options="transportOptions" />
      </Field>
      <template v-if="formTransport === 'stdio'">
        <Field :label="t('settings.mcp.commandLabel')">
          <Input v-model="formCommand" :placeholder="t('settings.mcp.commandPlaceholder')" />
        </Field>
        <Field :label="t('settings.mcp.argsLabel')">
          <Input v-model="formArgs" />
        </Field>
      </template>
      <template v-else>
        <Field :label="t('settings.mcp.urlLabel')">
          <Input v-model="formUrl" :placeholder="t('settings.mcp.urlPlaceholder')" />
        </Field>
      </template>
      <div class="mcp-panel__form-actions">
        <Button variant="secondary" size="sm" @click="closeForm">{{ t('settings.mcp.cancel') }}</Button>
        <Button variant="primary" size="sm" :disabled="!canSave" @click="saveServer">
          {{ t('settings.mcp.save') }}
        </Button>
      </div>
    </div>

    <div v-if="loading && servers.length === 0" class="mcp-panel__loading">
      <Spinner />
    </div>
    <EmptyState v-else-if="servers.length === 0" :title="t('settings.mcp.empty')" />
    <div v-else class="mcp-panel__list">
      <div v-for="srv in servers" :key="`${srv.source}:${srv.name}`" class="mcp-panel__row">
        <div class="mcp-panel__info">
          <div class="mcp-panel__name-row">
            <span class="mcp-panel__name">{{ srv.name }}</span>
            <Badge>{{ srv.source }}</Badge>
            <Badge v-if="inspections[srv.name]?.authStatus">
              {{ inspections[srv.name]!.authStatus }}
            </Badge>
          </div>
          <code class="mcp-panel__summary">{{ serverSummary(srv) }}</code>
          <p v-if="!srv.mutable" class="mcp-panel__hint">
            {{ t('settings.mcp.readOnlyHint', { origin: srv.origin }) }}
          </p>
          <p v-if="inspections[srv.name]?.error" class="mcp-panel__error">
            {{ inspections[srv.name]!.error }}
          </p>
        </div>
        <div class="mcp-panel__row-actions">
          <Button
            variant="secondary"
            size="sm"
            :disabled="busyServer === srv.name"
            @click="testServer(srv.name)"
          >
            {{ busyServer === srv.name ? t('settings.mcp.testing') : t('settings.mcp.test') }}
          </Button>
          <Button
            v-if="inspections[srv.name]?.authStatus === 'oauth-required' || inspections[srv.name]?.authStatus === 'oauth-expired'"
            variant="primary"
            size="sm"
            :disabled="busyServer === srv.name"
            @click="authorizeServer(srv)"
          >
            {{ t('settings.mcp.connect') }}
          </Button>
          <Button
            v-if="inspections[srv.name]?.authStatus === 'oauth-authorized'"
            variant="secondary"
            size="sm"
            :disabled="busyServer === srv.name"
            @click="resetAuth(srv)"
          >
            {{ t('settings.mcp.resetAuth') }}
          </Button>
          <template v-if="srv.mutable">
            <Button variant="secondary" size="sm" @click="openEdit(srv)">
              {{ t('settings.mcp.edit') }}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              :disabled="busyServer === srv.name"
              @click="removeServer(srv.name)"
            >
              {{ t('settings.mcp.remove') }}
            </Button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mcp-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.mcp-panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}
.mcp-panel__title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
}
.mcp-panel__subtitle {
  margin: var(--space-1) 0 0;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
.mcp-panel__head-actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.mcp-panel__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-elevated);
}
.mcp-panel__form-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.mcp-panel__loading {
  display: flex;
  justify-content: center;
  padding: var(--space-6);
}
.mcp-panel__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.mcp-panel__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  flex-wrap: wrap;
}
.mcp-panel__info {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
  flex: 1 1 240px;
}
.mcp-panel__name-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.mcp-panel__name {
  font-weight: var(--weight-medium);
}
.mcp-panel__summary {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.mcp-panel__hint {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mcp-panel__error {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-danger);
}
.mcp-panel__row-actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
</style>
