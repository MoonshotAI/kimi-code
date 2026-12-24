<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { AppMcpEntry } from '../../../core/api';
import { Icon, IconButton } from '../../../ui';
import {
  isMcpAuthInProgress,
  mcpEntryKey,
  useMcpAuthorization,
  useMcpPanel,
  type ExtensionListErrorKind,
  type McpPanelGroups,
  type SectionExpansion,
} from '../../../client/composables';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import EnableSwitch from '../EnableSwitch.vue';
import ExtensionRow from '../ExtensionRow.vue';
import ListState from '../ListState.vue';
import McpAuthActions from '../McpAuthActions.vue';
import RowMenu from '../RowMenu.vue';
import SectionList from '../SectionList.vue';
import SourceTag from '../SourceTag.vue';
import McpAuthStatusBadge from '../McpAuthStatusBadge.vue';
import PageEmptyState from '../PageEmptyState.vue';
import StatusBadge from '../StatusBadge.vue';
import McpDeleteDialog from './McpDeleteDialog.vue';
import ScopeHint from '../ScopeHint.vue';

const props = withDefaults(defineProps<{
  search?: string;
  groups: McpPanelGroups;
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  errorKind?: ExtensionListErrorKind | null;
  busy?: Record<string, boolean>;
  projectId?: string | null;
  projectNameOf?: (projectId: string | undefined) => string | undefined;
  expansion?: SectionExpansion;
}>(), {
  search: '',
  loading: false,
  loaded: false,
  error: null,
  errorKind: null,
  busy: undefined,
  projectId: null,
  projectNameOf: undefined,
  expansion: undefined,
});

const emit = defineEmits<{
  edit: [entry: AppMcpEntry];
  toggle: [entry: AppMcpEntry, enabled: boolean];
  delete: [entry: AppMcpEntry];
  managePlugin: [pluginId: string];
  authorized: [entry: AppMcpEntry, result: 'success' | 'cancelled' | 'failed', error: string | undefined];
  browseMarketplace: [];
  retry: [];
}>();

const { t } = useI18n();
const {
  sections,
  emptyCustomText,
  isEmpty,
  searching,
  displayName,
  transportLabel,
  projectLabel,
  authState,
  authVisible,
  isMcpAuthAuthorized,
  menuItems,
  hasActions,
  onRowSelect,
  onMenuSelect,
  startAuthorize,
  cancelAuth,
  deleteTarget,
  deleteBusy,
  closeDelete,
  resetTarget,
  confirmReset,
} = useMcpPanel({
  search: () => props.search,
  groups: () => props.groups,
  busy: () => props.busy,
  projectId: () => props.projectId,
  projectNameOf: () => props.projectNameOf,
  authorization: useMcpAuthorization(),
  onEdit: (entry) => emit('edit', entry),
  onDelete: (entry) => emit('delete', entry),
  onManagePlugin: (pluginId) => emit('managePlugin', pluginId),
  onAuthorized: (entry, result, error) => emit('authorized', entry, result, error),
});

function openAuthorizationLink(entry: AppMcpEntry): void {
  const url = authState(entry)?.authorizationUrl;
  if (url !== undefined) window.open(url, '_blank', 'noopener,noreferrer');
}

function scopeProjectName(entry: AppMcpEntry): string {
  const projectId = entry.shadowedByProject?.projectId ?? entry.projectId;
  return props.projectNameOf?.(projectId) ?? projectId ?? '';
}
</script>
<template>
  <ListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    :error-title="t('plugins.installedLoadFailed')"
    :error-mode="errorKind === 'network' ? 'plain' : 'raw'"
    @retry="emit('retry')"
  >
    <PageEmptyState
      v-if="!searching && isEmpty"
      icon="mcp"
      :title="t('plugins.mcp.emptyAllTitle')"
      :hint="t('plugins.mcp.emptyAllHint')"
      :action-label="t('plugins.browseMarketplace')"
      @action="emit('browseMarketplace')"
    />
    <SectionList
      v-else
      :sections="sections"
      :row-key="mcpEntryKey"
      :empty-custom-text="emptyCustomText"
      :searching="searching"
      :search-query="search.trim()"
      :search-title="t('plugins.searchEmptyMcpTitle')"
      :search-target="t('plugins.searchTargetMcp')"
      group-attr="data-mcp-group"
      :expansion="expansion"
    >
      <template #row="{ row: entry }">
        <ExtensionRow
          icon="mcp"
          :title="displayName(entry)"
          :description="entry.description ?? ''"
          :clickable="entry.source === 'custom' && entry.editable"
          @select="onRowSelect(entry)"
        >
          <template #badge>
            <ScopeHint
              v-if="entry.shadowedByProject"
              :text="t('plugins.mcp.shadowedByProject', { name: scopeProjectName(entry) })"
              :tooltip="t('plugins.mcp.shadowedByProjectTooltip')"
            />
            <ScopeHint
              v-else-if="entry.coversGlobal"
              :text="t('plugins.mcp.coversGlobal', { name: scopeProjectName(entry) })"
              :tooltip="t('plugins.mcp.coversGlobalTooltip')"
            />
            <StatusBadge
              v-else-if="entry.overriddenBy"
              tone="muted"
              :text="t('plugins.mcp.overridden')"
              :tooltip="t('plugins.mcp.overriddenByManaged')"
            />
            <McpAuthStatusBadge
              v-if="authVisible(entry) && !isMcpAuthInProgress(authState(entry))"
              :state="authState(entry)!"
            />
            <SourceTag
              :project-name="entry.scope === 'project' ? projectLabel(entry) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
              :plugin-tooltip="entry.source === 'plugin' ? t('plugins.pluginCoexist') : undefined"
            />
          </template>
          <template v-if="isMcpAuthInProgress(authState(entry)) || !entry.description" #detail>
            <McpAuthStatusBadge v-if="isMcpAuthInProgress(authState(entry))" :state="authState(entry)!" />
            <span v-else class="mcp-row__endpoint">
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
            <IconButton
              v-if="authState(entry)?.phase === 'waiting' && authState(entry)?.authorizationUrl"
              size="sm"
              :label="t('plugins.openAuthorizationLink')"
              :tooltip="t('plugins.openAuthorizationLink')"
              @click="openAuthorizationLink(entry)"
            >
              <Icon name="external-link" size="sm" />
            </IconButton>
            <McpAuthActions
              v-if="authVisible(entry) && !isMcpAuthAuthorized(authState(entry))"
              :action-label="authState(entry)?.phase === 'idle' ? t('plugins.authorize') : undefined"
              :show-cancel="authState(entry)?.phase === 'waiting'"
              @action="startAuthorize(entry)"
              @cancel="cancelAuth(entry)"
            />
            <EnableSwitch
              v-if="entry.editable && !entry.overriddenBy"
              :model-value="entry.enabled"
              :disabled="busy?.[mcpEntryKey(entry)] === true"
              :label="t('plugins.mcp.enableServer')"
              :tooltip="t(entry.enabled ? 'plugins.clickToDisable' : 'plugins.clickToEnable')"
              @update:model-value="emit('toggle', entry, $event)"
            />
            <EnableSwitch
              v-else-if="entry.editable && entry.overriddenBy"
              :model-value="false"
              disabled
              :label="t('plugins.mcp.enableServer')"
            />
          </template>
        </ExtensionRow>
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
