<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Switch, Tooltip } from '@moonshot-ai/app-ui';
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
import { itemProjectLabel, isItemConfigError, matchesItemQuery } from '../itemUtils';
import ItemRow from '../ItemRow.vue';
import ListState from '../ListState.vue';
import RowMenu, { type RowMenuItem } from '../RowMenu.vue';
import SectionList, { type Section } from '../SectionList.vue';
import SourceTag from '../SourceTag.vue';
import McpAuthStatusBadge from '../McpAuthStatusBadge.vue';
import { isMcpAuthAuthorized, isMcpAuthVisible, showMcpResetFailedToast } from '../mcpAuthPresentation';
import { useDeleteConfirm } from '../useDeleteConfirm';
import McpDeleteDialog from './McpDeleteDialog.vue';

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

const sections = computed<Section<AppMcpEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppMcpEntry) => matchesItemQuery(query, [entry.name, displayName(entry), entry.description, entry.summary, entry.plugin?.name]);
  return [
    { key: 'custom', title: t('plugins.mcp.customServers'), rows: props.groups.custom.filter(filterBy), showEmpty: true },
    { key: 'managed', title: t('settings.plugins.managed'), rows: props.groups.managed.filter(filterBy) },
    { key: 'plugin', title: t('plugins.mcp.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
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
  if (transport === 'stdio') return t('plugins.mcp.transportStdio');
  if (transport === 'sse') return t('plugins.mcp.transportSse');
  return t('plugins.mcp.transportHttp');
}

function authStateKeyOf(entry: AppMcpEntry): string {
  return entry.source === 'custom' ? customMcpAuthStateKey(entry) : entry.name;
}

function authState(entry: AppMcpEntry): McpAuthorizationViewState | undefined {
  if (!entry.enabled || entry.transport === 'stdio' || entry.source === 'managed' || entry.overriddenBy !== undefined) {
    return undefined;
  }
  return states[authStateKeyOf(entry)];
}

function authVisible(entry: AppMcpEntry): boolean {
  return isMcpAuthVisible(authState(entry));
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

function menuItems(entry: AppMcpEntry): RowMenuItem[] {
  const items: RowMenuItem[] = [];
  const custom = entry.source === 'custom' && entry.editable;
  if (custom) {
    items.push({ key: 'edit', label: t('plugins.mcp.edit'), icon: 'pencil' });
  } else if (entry.source === 'plugin' && entry.plugin !== undefined) {
    items.push({ key: 'manage-plugin', label: t('plugins.mcp.managePlugin'), icon: 'plugin' });
  }
  if (isMcpAuthAuthorized(authState(entry)) && authState(entry)?.phase === 'idle') {
    items.push({ key: 'reset-auth', label: t('plugins.cancelAuthorization'), icon: 'log-out' });
  }
  if (custom) {
    items.push({ key: 'delete', label: t('plugins.delete'), icon: 'trash', danger: true });
  }
  return items;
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
  if (key === 'delete') openDelete(entry);
  if (key === 'reset-auth') resetTarget.value = entry;
  if (key === 'manage-plugin' && entry.plugin !== undefined) emit('managePlugin', entry.plugin.id);
}

const pendingAuthEntry = ref<AppMcpEntry | null>(null);
const resetTarget = ref<AppMcpEntry>();
const {
  target: deleteTarget,
  busy: deleteBusy,
  open: openDelete,
  close: closeDelete,
} = useDeleteConfirm<AppMcpEntry>((entry) => props.busy?.[mcpEntryKey(entry)] === true);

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
  const target = authTargetOf(entry);
  await reset(target);
  const error = states[target.runtimeName]?.error;
  if (error !== undefined) showMcpResetFailedToast(t, error);
}
</script>

<template>
  <ListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    :error-title="t('plugins.installedLoadFailed')"
    :error-mode="isItemConfigError(error) ? 'raw' : 'plain'"
    @retry="emit('retry')"
  >
    <SectionList
      :sections="sections"
      :row-key="mcpEntryKey"
      :empty-custom-text="t('plugins.mcp.emptyCustom')"
      :empty-custom-hint="t('plugins.mcp.emptyCustomHint')"
      :searching="searching"
      :search-query="search.trim()"
      :search-title="t('plugins.searchEmptyMcpTitle')"
      :search-target="t('plugins.searchTargetMcp')"
      group-attr="data-mcp-group"
    >
      <template #row="{ row: entry }">
        <ItemRow
          icon="mcp"
          :title="displayName(entry)"
          :description="entry.description ?? ''"
          :clickable="entry.source === 'custom' && entry.editable"
          @select="onRowSelect(entry)"
        >
          <template #badge>
            <Tooltip
              v-if="entry.overriddenBy"
              :text="t('plugins.mcp.overriddenByManaged')"
              placement="bottom"
              arrow
            >
              <span class="ext-status-badge ext-status-badge--muted" tabindex="0">
                <span class="ext-status-badge__dot" aria-hidden="true" />
                <span>{{ t('plugins.mcp.overridden') }}</span>
              </span>
            </Tooltip>
            <McpAuthStatusBadge v-if="authVisible(entry)" :state="authState(entry)!" />
            <SourceTag
              :project-name="entry.scope === 'project' ? itemProjectLabel(entry, projectNameOf) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
            />
          </template>
          <template v-if="!entry.description" #detail>
            <span class="mcp-row__endpoint">
              <span class="mcp-row__transport">{{ transportLabel(entry.transport) }}</span>
              <span v-if="entry.summary" class="mcp-row__summary">{{ entry.summary }}</span>
            </span>
          </template>
          <template v-if="hasActions(entry)" #actions>
            <RowMenu
              :items="menuItems(entry)"
              reveal-on-hover
              @select="onMenuSelect(entry, $event)"
            />
            <template v-if="authVisible(entry) && !isMcpAuthAuthorized(authState(entry))">
              <Button
                v-if="authState(entry)?.phase === 'waiting' && authState(entry)?.authorizationUrl !== undefined"
                size="xs"
                variant="secondary"
                @click="openAuthorizationUrl(authState(entry)!.authorizationUrl!)"
              >
                {{ t('plugins.openAuthorizationLink') }}
              </Button>
              <Button
                v-if="authState(entry)?.phase === 'waiting'"
                size="xs"
                variant="secondary"
                @click="cancel(authStateKeyOf(entry))"
              >
                {{ t('plugins.cancelAuthorization') }}
              </Button>
              <Button
                v-else-if="authState(entry)?.phase === 'idle'"
                size="xs"
                variant="secondary"
                @click="startAuthorize(entry)"
              >
                {{ t('plugins.authorize') }}
              </Button>
            </template>
            <Tooltip
              v-if="entry.editable && !entry.overriddenBy"
              :text="t(entry.enabled ? 'plugins.clickToDisable' : 'plugins.clickToEnable')"
              placement="bottom"
              arrow
            >
              <Switch
                :model-value="entry.enabled"
                :disabled="busy?.[mcpEntryKey(entry)] === true"
                :label="t('plugins.mcp.enableServer')"
                @update:model-value="emit('toggle', entry, $event)"
              />
            </Tooltip>
            <Switch
              v-else-if="entry.editable"
              :model-value="false"
              disabled
              :label="t('plugins.mcp.enableServer')"
            />
          </template>
        </ItemRow>
      </template>
    </SectionList>
  </ListState>
  <ConfirmDialog
    :open="resetTarget !== undefined"
    :title="t('plugins.cancelAuthorization')"
    :message="resetTarget === undefined
      ? ''
      : t('plugins.resetAuthorizationConfirmMessage', { name: displayName(resetTarget) })"
    :confirm-label="t('plugins.cancelAuthorization')"
    variant="danger"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @confirm="confirmReset"
    @cancel="resetTarget = undefined"
  />
  <McpDeleteDialog
    :entry="deleteTarget"
    :busy="deleteBusy"
    @confirm="emit('delete', $event)"
    @cancel="closeDelete"
  />
</template>

<style scoped>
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
</style>
