<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Spinner,
  Switch,
  Tooltip,
  menuNavigationIndex,
} from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '@moonshot-ai/app-components';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import McpServerFormDialog from './McpServerFormDialog.vue';
import { useMcpServers } from './useMcpServers';
import {
  buildConfigFromForm,
  type McpServerFormValues,
  type McpServerView,
} from './mcpModel';

const { t } = useI18n();
const wsStore = workspacesStore();
const { confirm } = useConfirmDialog();
const mcp = useMcpServers();

const expandedName = ref<string | null>(null);
const formOpen = ref(false);
const editingServer = ref<McpServerView | null>(null);
const formError = ref<string | null>(null);
const formSaving = ref(false);
const copiedKey = ref<string | null>(null);
const menuForName = ref<string | null>(null);

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open: menuOpen, menuStyle, toggleAnchored, close: closeMenu } = useAnchoredMenu(menuRef);

const currentProjectName = computed(() => wsStore.visibleWorkspace?.name ?? '');

const groups = computed(() => {
  const project = mcp.servers.value.filter((s) => s.scope === 'project');
  const global = mcp.servers.value.filter((s) => s.scope === 'global');
  return [
    { key: 'project', title: t('settings.mcp.project'), hint: currentProjectName.value, items: project },
    { key: 'global', title: t('settings.mcp.global'), hint: '~/.kimi-code/mcp.json', items: global },
  ].filter((group) => group.items.length > 0);
});

const menuServer = computed(() => mcp.servers.value.find((s) => s.name === menuForName.value));

watch(
  () => mcp.servers.value.map((s) => `${s.name}:${s.status}`).join(','),
  () => {
    if (expandedName.value !== null && !mcp.servers.value.some((s) => s.name === expandedName.value)) {
      expandedName.value = null;
    }
  },
);

function rowSummary(s: McpServerView): string {
  if (!s.enabled || s.status === 'disabled') return t('settings.mcp.disabled');
  if (s.status === 'connected') return t('settings.mcp.toolCount', { count: s.tools.length });
  if (s.status === 'pending') return t('settings.mcp.pending');
  if (s.status === 'needs-auth') return t('settings.mcp.needsAuth');
  if (s.status === 'failed') return t('settings.mcp.failed');
  return t('settings.mcp.idle');
}

function dotClass(s: McpServerView): string {
  if (!s.enabled || s.status === 'disabled' || s.status === 'idle') return 'is-off';
  if (s.status === 'connected') return 'is-ok';
  if (s.status === 'failed') return 'is-err';
  return 'is-warn';
}

function toggleExpand(s: McpServerView): void {
  if (expandedName.value === s.name) {
    expandedName.value = null;
    return;
  }
  expandedName.value = s.name;
  void mcp.probeToolsIfNeeded(s);
}

async function onToggle(s: McpServerView, on: boolean): Promise<void> {
  await mcp.toggleServer(s, on);
}

function openAdd(): void {
  editingServer.value = null;
  formError.value = null;
  formOpen.value = true;
}

function openEdit(s: McpServerView): void {
  closeMenu();
  editingServer.value = s;
  formError.value = null;
  formOpen.value = true;
}

async function onFormSubmit(values: McpServerFormValues): Promise<void> {
  formSaving.value = true;
  formError.value = null;
  try {
    const editing = editingServer.value;
    const rawCatalog = editing ? await mcp.refreshRawForEdit(editing.name) : undefined;
    const config = buildConfigFromForm(values, rawCatalog);
    const ok = editing
      ? await mcp.updateServer(editing.name, config)
      : await mcp.addServer({ name: values.name.trim(), ...config }, values.scope);
    if (!ok) {
      formError.value = mcp.actionError.value ?? 'Failed to save MCP server';
      return;
    }
    formOpen.value = false;
    if (!editing) expandedName.value = values.name.trim();
  } finally {
    formSaving.value = false;
  }
}

async function onTest(values: McpServerFormValues) {
  const editing = editingServer.value;
  const rawCatalog = editing ? await mcp.refreshRawForEdit(editing.name) : undefined;
  const config = buildConfigFromForm(values, rawCatalog);
  return mcp.testServer({
    server: { name: values.name.trim() || 'probe', ...config },
    cwd: mcp.cwd.value,
  });
}

async function onRemove(s: McpServerView): Promise<void> {
  closeMenu();
  const ok = await confirm({
    title: t('settings.mcp.removeConfirmTitle'),
    message: t('settings.mcp.removeConfirmMessage', { name: s.name }),
    confirmLabel: t('settings.mcp.remove'),
    variant: 'danger',
  });
  if (!ok) return;
  if (expandedName.value === s.name) expandedName.value = null;
  await mcp.removeServer(s.name);
}

function copyText(key: string, text: string): void {
  void copyTextToClipboard(text);
  copiedKey.value = key;
  setTimeout(() => { if (copiedKey.value === key) copiedKey.value = null; }, 1400);
}

async function onMore(e: MouseEvent, s: McpServerView): Promise<void> {
  if (menuOpen.value && menuForName.value === s.name) {
    closeMenu();
    menuForName.value = null;
    return;
  }
  menuForName.value = s.name;
  await toggleAnchored(e, 'right');
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation();
    closeMenu();
    return;
  }
  const items = [...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? [])];
  const next = menuNavigationIndex(event.key, event.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}
</script>

<template>
  <section class="sec mcp-panel">
    <div class="sec-head mcp-page-head">
      <h3 class="sec-title">{{ t('settings.mcp.title') }}</h3>
      <Button size="sm" variant="ghost" @click="openAdd">
        <Icon name="plus" size="md" />
        {{ t('settings.mcp.addShort') }}
      </Button>
    </div>

    <p v-if="!mcp.isLocal.value" class="mcp-notice">{{ t('settings.mcp.localOnlyHint') }}</p>
    <p v-if="mcp.actionError.value" class="mcp-action-error" role="alert">{{ mcp.actionError.value }}</p>

    <div v-if="mcp.loading.value && !mcp.loaded.value" class="mcp-loading">
      <Spinner size="sm" />
      <span>{{ t('common.loading') }}</span>
    </div>

    <div v-else-if="mcp.loadError.value" class="mcp-load-error" role="alert">
      <span>{{ mcp.loadError.value }}</span>
      <Button size="xs" variant="secondary" @click="mcp.refresh">{{ t('common.errorBoundaryRetry') }}</Button>
    </div>

    <EmptyState
      v-else-if="mcp.servers.value.length === 0"
      :title="t('settings.mcp.emptyTitle')"
      :hint="t('settings.mcp.emptyHint')"
    />

    <template v-else>
      <section v-for="group in groups" :key="group.key" class="mcp-group">
        <div class="mcp-group-head">
          <h4 class="mcp-group-title">{{ group.title }}</h4>
          <span class="mcp-group-hint">{{ group.hint }}</span>
        </div>
        <div class="settings-group settings-group-divided">
          <article
            v-for="s in group.items"
            :key="s.name"
            class="mcp-item"
            :class="{ 'is-disabled': !s.enabled, 'is-expanded': expandedName === s.name }"
            :data-server-id="s.name"
          >
            <div class="mcp-row">
              <button type="button" class="mcp-main" :aria-expanded="expandedName === s.name" @click="toggleExpand(s)">
                <span class="mcp-copy">
                  <span class="mcp-name">{{ s.name }}</span>
                  <span class="mcp-summary"><span class="mcp-dot" :class="dotClass(s)" />{{ rowSummary(s) }}</span>
                </span>
              </button>
              <div class="mcp-actions" @click.stop>
                <Button
                  v-if="s.enabled && s.status === 'failed'"
                  size="xs"
                  variant="secondary"
                  :loading="mcp.busyNames.value[s.name]"
                  @click="mcp.reconnectServer(s)"
                >
                  {{ mcp.busyNames.value[s.name] ? t('settings.mcp.reconnecting') : t('settings.mcp.reconnect') }}
                </Button>
                <IconButton
                  size="sm"
                  :label="t('settings.mcp.moreActions')"
                  :tooltip="t('settings.mcp.moreActions')"
                  :aria-expanded="menuOpen && menuForName === s.name"
                  @click="onMore($event, s)"
                >
                  <Icon name="dots-horizontal" size="md" />
                </IconButton>
                <Tooltip :text="s.toggleable ? null : t('settings.mcp.readOnlyEntry')">
                  <div>
                    <Switch
                      :model-value="s.enabled"
                      :disabled="!s.toggleable || mcp.busyNames.value[s.name]"
                      :label="s.name"
                      @update:model-value="onToggle(s, $event)"
                    />
                  </div>
                </Tooltip>
                <IconButton
                  size="sm"
                  :label="expandedName === s.name ? t('settings.mcp.collapse') : t('settings.mcp.expand')"
                  :tooltip="expandedName === s.name ? t('settings.mcp.collapse') : t('settings.mcp.expand')"
                  @click="toggleExpand(s)"
                >
                  <Icon :name="expandedName === s.name ? 'chevron-up' : 'chevron-down'" size="sm" />
                </IconButton>
              </div>
            </div>

            <div v-if="expandedName === s.name" class="mcp-expand">
              <div class="mcp-target-row">
                <code class="mcp-target mono" :title="s.target">{{ s.target }}</code>
                <IconButton
                  size="sm"
                  :label="copiedKey === s.name ? t('settings.mcp.copied') : t('settings.mcp.copyPath')"
                  :tooltip="copiedKey === s.name ? t('settings.mcp.copied') : t('settings.mcp.copyPath')"
                  @click="copyText(s.name, s.target)"
                >
                  <Icon :name="copiedKey === s.name ? 'check' : 'copy'" size="sm" />
                </IconButton>
              </div>
              <div v-if="s.enabled && s.status === 'failed' && s.error" class="mcp-error">{{ s.error }}</div>
              <ul v-if="s.enabled && s.tools.length > 0" class="mcp-tools">
                <li v-for="tool in s.tools" :key="tool.name" class="mcp-tool">
                  <code class="mcp-tool-name">{{ tool.name }}</code>
                  <span class="mcp-tool-desc">{{ tool.description }}</span>
                </li>
              </ul>
              <div v-else class="mcp-empty">
                <template v-if="!s.enabled">{{ t('settings.mcp.emptyToolsDisabled') }}</template>
                <template v-else-if="s.status === 'pending' || s.status === 'idle'">{{ t('settings.mcp.emptyToolsPending') }}</template>
                <template v-else-if="s.status === 'needs-auth'">{{ t('settings.mcp.emptyToolsAuth') }}</template>
                <template v-else>{{ t('settings.mcp.emptyToolsFailed') }}</template>
              </div>
            </div>
          </article>
        </div>
      </section>
    </template>

    <Transition name="ui-menu-pop">
      <Menu v-if="menuOpen && menuServer" ref="menuRef" class="ui-menu-floating" :style="menuStyle" @click.stop @keydown="onMenuKeydown">
        <MenuItem v-if="menuServer.editable" @click="openEdit(menuServer)">
          <Icon name="pencil" size="sm" />{{ t('settings.mcp.editConfig') }}
        </MenuItem>
        <MenuItem :disabled="!menuServer.enabled" @click="closeMenu(); mcp.reconnectServer(menuServer)">
          <Icon name="refresh" size="sm" />{{ t('settings.mcp.reconnect') }}
        </MenuItem>
        <MenuItem @click="closeMenu(); copyText(`${menuServer.name}:path`, menuServer.origin)">
          <Icon name="copy" size="sm" />{{ copiedKey === `${menuServer.name}:path` ? t('settings.mcp.copied') : t('settings.mcp.copyPath') }}
        </MenuItem>
        <MenuItem v-if="menuServer.removable" danger @click="onRemove(menuServer)">
          <Icon name="trash" size="sm" />{{ t('settings.mcp.remove') }}
        </MenuItem>
      </Menu>
    </Transition>

    <McpServerFormDialog
      :open="formOpen"
      :editing="editingServer"
      :has-workspace="!!mcp.cwd.value"
      :saving="formSaving"
      :error="formError"
      :on-test="onTest"
      @close="formOpen = false"
      @submit="onFormSubmit"
    />
  </section>
</template>

<style scoped src="@moonshot-ai/app-components/settings-common.css"></style>

<style scoped>
.mcp-panel {
  padding-top: 0;
  display: flex;
  flex-direction: column;
}
.mcp-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}
.mcp-page-head .sec-title { margin: 0; }
.mcp-notice { margin: 0 0 var(--space-3); font-size: var(--text-xs); color: var(--color-text-muted); }
.mcp-action-error,
.mcp-load-error { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); margin-bottom: var(--space-3); font-size: var(--text-xs); color: var(--color-danger); }
.mcp-loading { display: flex; align-items: center; justify-content: center; gap: var(--space-2); padding: var(--space-6) 0; color: var(--color-text-muted); font-size: var(--text-sm); }

.mcp-group + .mcp-group { margin-top: var(--space-5); }
.mcp-group-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  margin: 0 2px var(--space-2);
}
.mcp-group-title {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.mcp-group-hint {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.mono { font-family: var(--font-mono); }

.mcp-item { background: transparent; }
.mcp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 56px;
}
.mcp-main {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  align-self: stretch;
  padding: 10px var(--space-4);
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.mcp-main:focus-visible { outline: none; box-shadow: inset var(--p-focus-ring); }
.mcp-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.mcp-name { font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--color-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mcp-summary { display: flex; align-items: center; gap: 5px; font-size: var(--text-xs); color: var(--color-text-muted); }
.mcp-item.is-disabled .mcp-name { color: var(--color-text-muted); }
.mcp-dot { width: 5px; height: 5px; border-radius: 50%; flex: none; }
.mcp-dot.is-ok { background: var(--color-success); }
.mcp-dot.is-err { background: var(--color-danger); }
.mcp-dot.is-warn { background: var(--color-warning); }
.mcp-dot.is-off { background: var(--color-text-quaternary); }

.mcp-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
  padding-right: var(--space-3);
}
.mcp-actions > .ui-button { margin-right: var(--space-1); }

.mcp-expand {
  margin: 0 var(--space-4) var(--space-3);
  padding: 10px var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-well);
}
.mcp-target-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.mcp-target {
  font-size: 11.5px;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.mcp-target-row :deep(.ui-icon-button) { width: 22px; height: 22px; flex: none; }
.mcp-error { margin-top: 6px; font-size: var(--text-xs); color: var(--color-danger); overflow-wrap: anywhere; }

.mcp-tools { list-style: none; margin: 6px 0 0; padding: 0; }
.mcp-tool {
  display: flex;
  align-items: baseline;
  gap: 14px;
  padding: 5px 0;
}
.mcp-tool-name { font-family: var(--font-mono); font-size: 11.5px; color: var(--color-text); flex: none; }
.mcp-tool-desc { font-size: var(--text-xs); color: var(--color-text-muted); line-height: 1.4; min-width: 0; }
.mcp-empty { margin-top: 6px; font-size: var(--text-xs); color: var(--color-text-faint); }

.mcp-panel :deep(.ui-switch) { width: 30px; height: 18px; --ui-switch-thumb: 14px; --ui-switch-inset: 2px; margin: 0 2px; }
.mcp-panel :deep(.ui-switch.is-on) { background: var(--color-text); border-color: var(--color-text); }
.mcp-panel :deep(.ui-switch.is-on .ui-switch__thumb) { background: var(--color-surface); }
</style>
