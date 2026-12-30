<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { computed, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { configStore } from '../../client/stores';
import type { AppProjectRoleAccess, AppProjectToolServer } from '../../core/api';
import { Button, Icon, Spinner, Switch } from '../../ui';
import type { IconName } from '../../ui/icons/icons';
import { BROWSER_TOOL_NAME } from '../../core/lib/browserToolName';
import { toolIconName } from '../lib/toolMeta';
import RoleServer from './RoleServer.vue';
import SettingsRow from './settings/SettingsRow.vue';
import SettingsSection from './settings/SettingsSection.vue';
import {
  commandsCanEdit,
  isReadOnlyAccess,
  isToolOn,
  ROLE_TOOLS,
  serverAccess,
  TOOL_GROUPS,
  withNewServers,
  withRoleTool,
  withServer,
  type RoleTool,
  type ServerAccess,
} from './roleAccess';

const props = defineProps<{
  access: AppProjectRoleAccess;
  newServersChosen: boolean;
  fileLimits: boolean;
  unreadable: boolean;
  loadServers?: () => Promise<AppProjectToolServer[]>;
}>();
const emit = defineEmits<{ change: [access: AppProjectRoleAccess]; newServersChosen: [] }>();

const { t, locale } = useI18n();
const loaded = shallowRef<AppProjectToolServer[]>();
const failed = ref(false);
const opened = ref<string>();

async function load(): Promise<void> {
  failed.value = false;
  try {
    loaded.value = (await props.loadServers?.()) ?? [];
  } catch {
    failed.value = true;
  }
}
onMounted(load);

const servers = computed<AppProjectToolServer[]>(() => {
  const present = loaded.value ?? [];
  const known = new Set(present.map((server) => server.name));
  const gone = Object.keys(props.access.servers).filter((name) => !known.has(name));
  return [...present, ...gone.map((name) => ({ name, status: 'disconnected' as const, tools: [] }))];
});
const names = computed(() => servers.value.map((server) => server.name));

const { experimentalFlags } = storeToRefs(configStore());
const available = (tool: RoleTool): boolean => tool.name !== 'NotifyUser' || experimentalFlags.value['notify_user'] === true;
const SECTIONS = [
  { id: 'files', tools: ['Read', 'Grep', 'Glob', 'ReadMediaFile', 'Write', 'Edit'] },
  { id: 'commands', tools: ['Bash', 'Agent'] },
  { id: 'web', tools: [BROWSER_TOOL_NAME, 'WebSearch', 'FetchURL'] },
  { id: 'other', tools: ['Skill', 'AskUserQuestion', 'NotifyUser', 'CronCreate', 'CronList', 'CronDelete'] },
] as const;
const sections = computed(() =>
  SECTIONS.map(({ id, tools }) => ({
    id,
    tools: ROLE_TOOLS.filter((tool) => (tools as readonly string[]).includes(tool.name) && available(tool)),
  })).filter(({ tools }) => tools.length > 0),
);
const ICONS: Readonly<Record<string, IconName>> = { browser: 'browser', readMediaFile: 'image' };
const iconOf = (tool: RoleTool): IconName => ICONS[tool.id] ?? toolIconName(tool.name);

function setServer(name: string, value: ServerAccess): void {
  emit('change', withServer(props.access, name, value, names.value, props.newServersChosen));
}

function setNewServers(allowed: boolean): void {
  emit('newServersChosen');
  emit('change', withNewServers(props.access, allowed, names.value));
}
</script>

<template>
  <SettingsSection :title="t('projectDetails.roleTools.title')">
    <p v-if="unreadable" class="unreadable" role="alert"><Icon name="alert-triangle" size="sm" /><span>{{ t('projectDetails.roleTools.unreadable') }}</span></p>
    <div v-for="{ id, tools } in sections" :key="id" class="kind" role="group" :aria-labelledby="`role-tools-${id}`">
      <h4 :id="`role-tools-${id}`" class="kind-title">{{ t(`projectDetails.roleTools.sections.${id}`) }}</h4>
      <div class="group groups">
        <SettingsRow
          v-for="tool in tools"
          :key="tool.name"
          :label="t(`projectDetails.roleTools.tools.${tool.id}`)"
          :hint="tool.id === 'browser' ? undefined : tool.name"
        >
          <template #lead><Icon :name="iconOf(tool)" size="sm" /></template>
          <Switch
            :model-value="isToolOn(access, tool)"
            :label="t(`projectDetails.roleTools.tools.${tool.id}`)"
            :data-role-tool="tool.name"
            @update:model-value="emit('change', withRoleTool(access, tool, $event))"
          />
        </SettingsRow>
      </div>
      <p v-if="id === 'files'" class="under" role="status">
        <template v-if="isReadOnlyAccess(access) && !(unreadable && access.off.length === TOOL_GROUPS.length)"><b>{{ t('projectDetails.roleTools.readOnly') }}</b>{{ locale.startsWith('zh') ? '' : ' ' }}{{ t('projectDetails.roleTools.readOnlyDetail') }}</template>
        <template v-else-if="commandsCanEdit(access)">{{ t('projectDetails.roleTools.commandsCanEdit') }}</template>
      </p>
    </div>
    <p v-if="fileLimits" class="under is-file">{{ t('projectDetails.roleTools.fileLimits') }}</p>
  </SettingsSection>
  <SettingsSection :title="t('projectDetails.roleTools.servers')">
    <div class="group">
      <div v-if="failed" class="state" role="alert">
        <span>{{ t('projectDetails.roleTools.loadFailed') }}</span>
        <Button size="xs" variant="secondary" @click="load">{{ t('projectDetails.retry') }}</Button>
      </div>
      <div v-else-if="loaded === undefined" class="state" role="status">
        <Spinner size="sm" />
        <span>{{ t('projectDetails.roleTools.loading') }}</span>
      </div>
      <div v-else-if="servers.length === 0" class="state">{{ t('projectDetails.roleTools.noServers') }}</div>
      <template v-else>
        <div class="servers">
          <RoleServer
            v-for="server in servers"
            :key="server.name"
            :server="server"
            :value="serverAccess(access, server.name)"
            :open="opened === server.name"
            @change="setServer(server.name, $event)"
            @update:open="opened = $event ? server.name : undefined"
          />
        </div>
        <SettingsRow class="new-servers" :label="t('projectDetails.roleTools.allowNew')">
          <Switch
            :model-value="access.newServers"
            :label="t('projectDetails.roleTools.allowNew')"
            data-new-servers
            @update:model-value="setNewServers"
          />
        </SettingsRow>
      </template>
    </div>
  </SettingsSection>
</template>

<style scoped>
.group { border-radius: var(--radius-xl); background: var(--color-well); }
.kind + .kind { margin-top: var(--space-3); }
.kind-title { margin: 0 var(--space-4) var(--space-1); font-size: var(--text-xs); font-weight: var(--weight-medium); line-height: 18px; color: var(--color-text-muted); }
.groups { padding: var(--space-1) 0; }
.groups > * { min-height: 44px; padding-block: var(--space-1); }
.servers { padding: var(--space-1) 0; }
.new-servers { min-height: 42px; padding-block: 6px; border-top: var(--p-hairline) solid var(--color-line); }
.unreadable { display: flex; align-items: flex-start; gap: var(--space-2); margin: 0 0 var(--space-3); line-height: 20px; color: var(--color-warning); }
.unreadable :deep(svg) { flex: none; margin-top: 3px; }
.under { margin: var(--space-2) var(--space-4) 0; font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.under:empty { display: none; }
.under b { font-weight: var(--weight-medium); color: var(--color-text); }
.state { display: flex; align-items: center; gap: var(--space-3); min-height: 52px; padding: 10px var(--space-4); color: var(--color-text-muted); }
</style>
