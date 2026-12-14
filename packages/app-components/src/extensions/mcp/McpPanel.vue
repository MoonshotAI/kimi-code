<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Switch } from '@moonshot-ai/app-ui';
import type { AppMcpEntry, AppMcpEntryTransport } from '@moonshot-ai/app-core/api';
import { customMcpAuthStateKey, mcpEntryKey, mcpTargetOf, useMcpAuthorization, usePlugins, type McpAuthorizationViewState } from '@moonshot-ai/app-client/composables';
import { extensionProjectLabel, matchesExtensionQuery } from '../extensionItemUtils';
import ExtensionItemRow from '../ExtensionItemRow.vue';
import ExtensionListState from '../ExtensionListState.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
import ExtensionSectionList, { type ExtensionSection } from '../ExtensionSectionList.vue';
import ExtensionSourceTag from '../ExtensionSourceTag.vue';

const props = withDefaults(defineProps<{
  search?: string;
  groups: {
    custom: AppMcpEntry[];
    plugin: AppMcpEntry[];
    managed: AppMcpEntry[];
  };
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  busy?: Record<string, boolean>;
  customTitle?: string;
  projectNameOf?: (projectId: string | undefined) => string | undefined;
}>(), {
  search: '',
  loading: false,
  loaded: false,
  error: null,
  busy: undefined,
  projectNameOf: undefined,
});

const emit = defineEmits<{
  add: [];
  edit: [entry: AppMcpEntry];
  toggle: [entry: AppMcpEntry, enabled: boolean];
  managePlugin: [pluginId: string];
  authorized: [entry: AppMcpEntry, result: 'success' | 'cancelled' | 'failed'];
  retry: [];
}>();

const { t, locale } = useI18n();
const { states, authorize, cancel } = useMcpAuthorization();
const { state: pluginsState } = usePlugins({ locale });

const normalizedQuery = computed(() => props.search.trim().toLocaleLowerCase());
const searching = computed(() => normalizedQuery.value !== '');

const sections = computed<ExtensionSection<AppMcpEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppMcpEntry) => matchesExtensionQuery(query, [entry.name, displayName(entry), entry.summary, entry.plugin?.name]);
  return [
    { key: 'custom', title: props.customTitle ?? t('extensions.mcp.customServers'), rows: props.groups.custom.filter(filterBy), showEmpty: true },
    { key: 'plugin', title: t('extensions.mcp.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
    { key: 'managed', title: t('extensions.mcp.managedGroup'), rows: props.groups.managed.filter(filterBy) },
  ];
});

function displayName(entry: AppMcpEntry): string {
  if (entry.source === 'plugin' && entry.plugin !== undefined) {
    const prefix = `plugin-${entry.plugin.id}:`;
    if (entry.name.startsWith(prefix)) return entry.name.slice(prefix.length);
  }
  return entry.name;
}

function transportLabel(transport: AppMcpEntryTransport): string {
  if (transport === 'stdio') return t('extensions.mcp.transportStdio');
  if (transport === 'sse') return t('extensions.mcp.transportSse');
  return t('extensions.mcp.transportHttp');
}

function isPluginDisabled(entry: AppMcpEntry): boolean {
  if (entry.source !== 'plugin' || entry.plugin === undefined) return false;
  const plugin = pluginsState.installed.find((item) => item.id === entry.plugin?.id);
  return plugin !== undefined && !plugin.enabled;
}

function authStateKeyOf(entry: AppMcpEntry): string {
  return entry.source === 'custom' ? customMcpAuthStateKey(entry) : entry.name;
}

function authState(entry: AppMcpEntry): McpAuthorizationViewState | undefined {
  if (!entry.enabled || entry.transport === 'stdio' || entry.managed) return undefined;
  return states[authStateKeyOf(entry)];
}

interface RowStatus {
  text: string;
  tone: 'warning' | 'danger' | 'muted';
  loading?: boolean;
  actionLabel?: string;
  cancelPending?: boolean;
  openUrl?: string;
}

function statusFor(entry: AppMcpEntry): RowStatus | undefined {
  if (isPluginDisabled(entry)) {
    return { text: t('extensions.mcp.pluginDisabled'), tone: 'muted' };
  }
  const auth = authState(entry);
  if (auth === undefined) return undefined;
  if (entry.source === 'plugin') {
    if (auth.status === 'oauth-required' || auth.status === 'oauth-expired') {
      return { text: t('extensions.mcp.needsAuthInPlugin', { name: entry.plugin?.name ?? '' }), tone: 'warning' };
    }
    return undefined;
  }
  if (auth.phase === 'waiting' || auth.phase === 'starting') {
    return {
      text: t('extensions.authorizing'),
      tone: 'muted',
      loading: true,
      cancelPending: auth.phase === 'waiting',
      openUrl: auth.authorizationUrl,
    };
  }
  if (auth.error !== undefined) {
    return { text: t('extensions.authFailed'), tone: 'danger', actionLabel: t('extensions.retryAuth') };
  }
  if (auth.status === 'oauth-required' || auth.status === 'oauth-expired') {
    return { text: t('extensions.mcp.needsAuth'), tone: 'warning', actionLabel: t('extensions.authorize') };
  }
  return undefined;
}

function menuItems(entry: AppMcpEntry): ExtensionRowMenuItem[] {
  if (entry.source === 'custom' && entry.editable) {
    return [{ key: 'edit', label: t('extensions.mcp.edit') }];
  }
  if (entry.source === 'plugin' && entry.plugin !== undefined) {
    return [{ key: 'manage-plugin', label: t('extensions.mcp.managePlugin') }];
  }
  return [];
}

function hasActions(entry: AppMcpEntry): boolean {
  const status = statusFor(entry);
  return entry.editable ||
    menuItems(entry).length > 0 ||
    status?.actionLabel !== undefined ||
    status?.cancelPending === true ||
    status?.openUrl !== undefined;
}

function openAuthorizationUrl(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

function onRowSelect(entry: AppMcpEntry): void {
  if (entry.source === 'custom' && entry.editable) emit('edit', entry);
}

function onMenuSelect(entry: AppMcpEntry, key: string): void {
  if (key === 'edit') emit('edit', entry);
  if (key === 'manage-plugin' && entry.plugin !== undefined) emit('managePlugin', entry.plugin.id);
}

const pendingAuthEntry = ref<AppMcpEntry | null>(null);

function settlePendingAuth(): void {
  const entry = pendingAuthEntry.value;
  if (entry === null) return;
  const current = states[customMcpAuthStateKey(entry)];
  if (current === undefined) return;
  if (current.status === 'oauth-authorized' && current.phase === 'idle' && !current.error) {
    pendingAuthEntry.value = null;
    emit('authorized', entry, 'success');
    return;
  }
  if (current.error !== undefined) {
    pendingAuthEntry.value = null;
    emit('authorized', entry, 'failed');
    return;
  }
  if (current.cancelled === true) {
    pendingAuthEntry.value = null;
    emit('authorized', entry, 'cancelled');
  }
}

watch(
  () => {
    const entry = pendingAuthEntry.value;
    if (entry === null) return '';
    const state = states[customMcpAuthStateKey(entry)];
    if (state === undefined) return '';
    return `${state.status ?? ''}:${state.phase}:${state.error ?? ''}:${state.cancelled === true}`;
  },
  settlePendingAuth,
);

async function startAuthorize(entry: AppMcpEntry): Promise<void> {
  const key = customMcpAuthStateKey(entry);
  const before = states[key];
  if (before?.openBlocked && before.authorizationUrl !== undefined) {
    window.open(before.authorizationUrl, '_blank');
    return;
  }
  if (before?.phase === 'waiting' || before?.phase === 'starting') return;
  const target = mcpTargetOf(entry);
  const cwd = target.scope === 'project' ? entry.projectDir : undefined;
  pendingAuthEntry.value = entry;
  await authorize({
    source: 'global',
    name: entry.name,
    runtimeName: key,
    ...(cwd === undefined ? {} : { cwd }),
  });
  settlePendingAuth();
}
</script>

<template>
  <ExtensionListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    @retry="emit('retry')"
  >
    <ExtensionSectionList
      :sections="sections"
      :row-key="mcpEntryKey"
      :empty-custom-text="t('extensions.mcp.emptyCustom')"
      :empty-custom-action="t('extensions.addMcp')"
      :searching="searching"
      :search-query="search.trim()"
      :search-target="t('extensions.searchTargetMcp')"
      group-attr="data-mcp-group"
      @empty-action="emit('add')"
    >
      <template #row="{ row: entry }">
        <ExtensionItemRow
          icon="mcp"
          :title="displayName(entry)"
          :status-text="statusFor(entry)?.text ?? ''"
          :status-tone="statusFor(entry)?.tone ?? 'warning'"
          :status-loading="statusFor(entry)?.loading ?? false"
          :dimmed="!entry.enabled || isPluginDisabled(entry)"
          :clickable="entry.source === 'custom' && entry.editable"
          @select="onRowSelect(entry)"
        >
          <template #badge>
            <ExtensionSourceTag
              :project-name="entry.scope === 'project' ? extensionProjectLabel(entry, projectNameOf) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
              :managed="entry.managed"
            />
          </template>
          <template #detail>
            <span class="mcp-row__endpoint">
              <span class="mcp-row__transport">{{ transportLabel(entry.transport) }}</span>
              <span v-if="entry.summary" class="mcp-row__summary">{{ entry.summary }}</span>
            </span>
          </template>
          <template v-if="hasActions(entry)" #actions>
            <Button
              v-if="statusFor(entry)?.openUrl"
              size="xs"
              variant="secondary"
              @click="openAuthorizationUrl(statusFor(entry)!.openUrl!)"
            >
              {{ t('extensions.openAuthorizationLink') }}
            </Button>
            <Button
              v-if="statusFor(entry)?.cancelPending"
              size="xs"
              variant="secondary"
              @click="cancel(authStateKeyOf(entry))"
            >
              {{ t('extensions.cancelAuthorization') }}
            </Button>
            <Button
              v-else-if="statusFor(entry)?.actionLabel"
              size="xs"
              variant="secondary"
              :class="{ 'mcp-row__action--warning': statusFor(entry)?.tone === 'warning' }"
              @click="startAuthorize(entry)"
            >
              {{ statusFor(entry)!.actionLabel }}
            </Button>
            <Switch
              v-if="entry.editable"
              :model-value="entry.enabled"
              :disabled="busy?.[mcpEntryKey(entry)] === true"
              :label="t('extensions.mcp.enableServer')"
              @update:model-value="emit('toggle', entry, $event)"
            />
            <ExtensionRowMenu
              v-if="menuItems(entry).length > 0"
              :items="menuItems(entry)"
              @select="onMenuSelect(entry, $event)"
            />
          </template>
        </ExtensionItemRow>
      </template>
    </ExtensionSectionList>
  </ExtensionListState>
</template>

<style scoped>
.mcp-row__endpoint {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  line-height: 20px;
}

.mcp-row__transport {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 16px;
}

.mcp-row__summary {
  min-width: 0;
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

button.mcp-row__action--warning {
  border-color: transparent;
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

button.mcp-row__action--warning:not(:disabled):hover {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}
</style>
