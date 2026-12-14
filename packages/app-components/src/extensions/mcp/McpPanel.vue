<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Spinner, Switch, Tooltip } from '@moonshot-ai/app-ui';
import type { AppMcpEntry, AppMcpEntryTransport } from '@moonshot-ai/app-core/api';
import {
  customMcpAuthStateKey,
  mcpEntryKey,
  mcpTargetOf,
  useMcpAuthorization,
  type McpAuthorizationTarget,
  type McpAuthorizationViewState,
} from '@moonshot-ai/app-client/composables';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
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
  delete: [entry: AppMcpEntry];
  managePlugin: [pluginId: string];
  authorized: [entry: AppMcpEntry, result: 'success' | 'cancelled' | 'failed'];
  retry: [];
}>();

const { t } = useI18n();
const { states, authorize, cancel, reset } = useMcpAuthorization();

const normalizedQuery = computed(() => props.search.trim().toLocaleLowerCase());
const searching = computed(() => normalizedQuery.value !== '');

const sections = computed<ExtensionSection<AppMcpEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppMcpEntry) => matchesExtensionQuery(query, [entry.name, displayName(entry), entry.description, entry.summary, entry.plugin?.name]);
  return [
    { key: 'custom', title: props.customTitle ?? t('extensions.mcp.customServers'), rows: props.groups.custom.filter(filterBy), showEmpty: true },
    { key: 'managed', title: t('settings.plugins.managed'), rows: props.groups.managed.filter(filterBy) },
    { key: 'plugin', title: t('extensions.mcp.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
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

function authStateKeyOf(entry: AppMcpEntry): string {
  return entry.source === 'custom' ? customMcpAuthStateKey(entry) : entry.name;
}

function authState(entry: AppMcpEntry): McpAuthorizationViewState | undefined {
  if (!entry.enabled || entry.transport === 'stdio' || entry.source === 'managed') return undefined;
  return states[authStateKeyOf(entry)];
}

function authVisible(entry: AppMcpEntry): boolean {
  const state = authState(entry);
  if (state === undefined) return false;
  return state.status === 'oauth-required' ||
    state.status === 'oauth-expired' ||
    state.status === 'oauth-authorized' ||
    state.phase !== 'idle' ||
    state.error !== undefined ||
    state.cancelled === true;
}

function authTargetOf(entry: AppMcpEntry): McpAuthorizationTarget {
  if (entry.source === 'plugin' && entry.plugin !== undefined) {
    return {
      pluginId: entry.plugin.id,
      serverName: displayName(entry),
      runtimeName: authStateKeyOf(entry),
    };
  }
  const target = mcpTargetOf(entry);
  return {
    source: 'global',
    name: entry.name,
    runtimeName: authStateKeyOf(entry),
    ...(target.scope === 'project' && entry.projectDir !== undefined ? { cwd: entry.projectDir } : {}),
  };
}

function menuItems(entry: AppMcpEntry): ExtensionRowMenuItem[] {
  if (entry.source === 'custom' && entry.editable) {
    return [
      { key: 'edit', label: t('extensions.mcp.edit') },
      { key: 'delete', label: t('extensions.delete'), danger: true, separatorBefore: true },
    ];
  }
  if (entry.source === 'plugin' && entry.plugin !== undefined) {
    return [{ key: 'manage-plugin', label: t('extensions.mcp.managePlugin') }];
  }
  return [];
}

function hasActions(entry: AppMcpEntry): boolean {
  return entry.editable || menuItems(entry).length > 0 || authVisible(entry);
}

function openAuthorizationUrl(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

function onRowSelect(entry: AppMcpEntry): void {
  if (entry.source === 'custom' && entry.editable) emit('edit', entry);
}

function onMenuSelect(entry: AppMcpEntry, key: string): void {
  if (key === 'edit') emit('edit', entry);
  if (key === 'delete') deleteTarget.value = entry;
  if (key === 'manage-plugin' && entry.plugin !== undefined) emit('managePlugin', entry.plugin.id);
}

const pendingAuthEntry = ref<AppMcpEntry | null>(null);
const resetTarget = ref<AppMcpEntry>();
const deleteTarget = ref<AppMcpEntry>();
const deleteBusy = computed(() => deleteTarget.value !== undefined && props.busy?.[mcpEntryKey(deleteTarget.value)] === true);

let deleteInFlight = false;
watch(deleteBusy, (busyNow) => {
  if (busyNow) {
    deleteInFlight = true;
    return;
  }
  if (!deleteInFlight) return;
  deleteInFlight = false;
  deleteTarget.value = undefined;
});

function settlePendingAuth(): void {
  const entry = pendingAuthEntry.value;
  if (entry === null) return;
  const current = authState(entry);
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
    const state = authState(entry);
    if (state === undefined) return '';
    return `${state.status ?? ''}:${state.phase}:${state.error ?? ''}:${state.cancelled === true}`;
  },
  settlePendingAuth,
);

async function startAuthorize(entry: AppMcpEntry): Promise<void> {
  const before = authState(entry);
  if (before?.openBlocked && before.authorizationUrl !== undefined) {
    openAuthorizationUrl(before.authorizationUrl);
    return;
  }
  if (before?.phase === 'waiting' || before?.phase === 'starting') return;
  pendingAuthEntry.value = entry;
  await authorize(authTargetOf(entry));
  settlePendingAuth();
}

async function confirmReset(): Promise<void> {
  const entry = resetTarget.value;
  if (entry === undefined) return;
  resetTarget.value = undefined;
  await reset(authTargetOf(entry));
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
          :dimmed="!entry.enabled"
          :clickable="entry.source === 'custom' && entry.editable"
          @select="onRowSelect(entry)"
        >
          <template #badge>
            <ExtensionSourceTag
              :project-name="entry.scope === 'project' ? extensionProjectLabel(entry, projectNameOf) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
            />
            <template v-if="authVisible(entry)">
              <span
                v-if="authState(entry)?.phase !== 'idle'"
                class="mcp-row__auth-status"
              >
                <Spinner size="sm" />
                {{ authState(entry)?.phase === 'resetting'
                  ? t('extensions.resettingAuthorization')
                  : t('extensions.authorizing') }}
              </span>
              <Tooltip
                v-else-if="authState(entry)?.error !== undefined"
                :text="authState(entry)?.error"
              >
                <span class="mcp-row__auth-error" role="alert">
                  {{ t('extensions.authFailed') }}
                </span>
              </Tooltip>
              <span
                v-else-if="authState(entry)?.status === 'oauth-authorized'"
                class="mcp-row__authorized"
              >
                {{ t('extensions.authorized') }}
              </span>
            </template>
          </template>
          <template #detail>
            <span v-if="entry.description" class="mcp-row__description">{{ entry.description }}</span>
            <span class="mcp-row__endpoint">
              <span class="mcp-row__transport">{{ transportLabel(entry.transport) }}</span>
              <span v-if="entry.summary" class="mcp-row__summary">{{ entry.summary }}</span>
            </span>
          </template>
          <template v-if="hasActions(entry)" #actions>
            <template v-if="authVisible(entry)">
              <template v-if="authState(entry)?.status === 'oauth-authorized'">
                <Button
                  v-if="authState(entry)?.phase === 'idle'"
                  size="xs"
                  variant="secondary"
                  @click="resetTarget = entry"
                >
                  {{ t('extensions.cancelAuthorization') }}
                </Button>
              </template>
              <template v-else>
                <Button
                  v-if="authState(entry)?.phase === 'waiting' && authState(entry)?.authorizationUrl !== undefined"
                  size="xs"
                  variant="secondary"
                  @click="openAuthorizationUrl(authState(entry)!.authorizationUrl!)"
                >
                  {{ t('extensions.openAuthorizationLink') }}
                </Button>
                <Button
                  v-if="authState(entry)?.phase === 'waiting'"
                  size="xs"
                  variant="secondary"
                  @click="cancel(authStateKeyOf(entry))"
                >
                  {{ t('extensions.cancelAuthorization') }}
                </Button>
                <Button
                  v-else-if="authState(entry)?.phase === 'idle'"
                  size="xs"
                  variant="secondary"
                  class="mcp-row__action--warning"
                  @click="startAuthorize(entry)"
                >
                  {{ authState(entry)?.cancelled !== true && authState(entry)?.error !== undefined
                    ? t('extensions.retryAuth')
                    : t('extensions.authorize') }}
                </Button>
              </template>
            </template>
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
  <ConfirmDialog
    :open="resetTarget !== undefined"
    :title="t('extensions.cancelAuthorization')"
    :message="resetTarget === undefined
      ? ''
      : t('extensions.resetAuthorizationConfirmMessage', { name: displayName(resetTarget) })"
    :confirm-label="t('extensions.cancelAuthorization')"
    variant="danger"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @confirm="confirmReset"
    @cancel="resetTarget = undefined"
  />
  <ConfirmDialog
    :open="deleteTarget !== undefined"
    :title="t('extensions.mcp.deleteConfirmTitle')"
    :message="deleteTarget === undefined ? '' : t('extensions.mcp.deleteConfirmMessage', { name: displayName(deleteTarget) })"
    :confirm-label="t('extensions.delete')"
    :loading="deleteBusy"
    variant="danger"
    size="sm"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(open) => { if (!open) deleteTarget = undefined; }"
    @confirm="deleteTarget !== undefined && emit('delete', deleteTarget)"
    @cancel="deleteTarget = undefined"
  />
</template>

<style scoped>
.mcp-row__description {
  overflow: hidden;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-row__endpoint {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  line-height: 18px;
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

.mcp-row__auth-status {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-row__auth-status :deep(.ui-spinner) {
  color: var(--color-text-quaternary);
}

.mcp-row__auth-error {
  flex: none;
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-row__authorized {
  flex: none;
  color: var(--color-success);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  line-height: 18px;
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
