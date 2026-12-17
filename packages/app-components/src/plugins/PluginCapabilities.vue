<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@moonshot-ai/app-ui';
import type { AppPluginCapabilities } from '@moonshot-ai/app-core/api';
import {
  isMcpAuthAuthorized,
  isMcpAuthVisible,
  type McpAuthorizationTarget,
  type McpAuthorizationViewState,
} from '@moonshot-ai/app-client/composables';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import ExtensionRow from './ExtensionRow.vue';
import McpAuthActions from './McpAuthActions.vue';
import McpAuthStatusBadge from './McpAuthStatusBadge.vue';
import RowMenu, { type RowMenuItem } from './RowMenu.vue';

type McpServer = AppPluginCapabilities['mcpServers'][number];

const props = withDefaults(defineProps<{
  capabilities?: AppPluginCapabilities;
  loading?: boolean;
  error?: string;
  pluginId?: string;
  authorization?: Readonly<Record<string, McpAuthorizationViewState>>;
  authorizationError?: string;
}>(), {
  capabilities: undefined,
  loading: false,
  error: undefined,
  pluginId: undefined,
  authorization: () => ({}),
  authorizationError: undefined,
});

const emit = defineEmits<{
  authorize: [target: McpAuthorizationTarget];
  cancel: [runtimeName: string];
  reset: [target: McpAuthorizationTarget];
  retry: [];
  retryCapabilities: [];
}>();

const { t } = useI18n();
const hasMcpServers = computed(() => (props.capabilities?.mcpServers.length ?? 0) > 0);
const hasSkills = computed(() => (props.capabilities?.skills.length ?? 0) > 0);
const visible = computed(() =>
  props.loading ||
  props.error !== undefined ||
  props.authorizationError !== undefined ||
  hasMcpServers.value ||
  hasSkills.value,
);

function authState(server: McpServer): McpAuthorizationViewState | undefined {
  if (props.pluginId === undefined) return undefined;
  return props.authorization[server.runtimeName];
}

function authVisible(server: McpServer): boolean {
  if (props.pluginId === undefined) return false;
  return isMcpAuthVisible(authState(server));
}

const authorizedMenuItems = computed<RowMenuItem[]>(() => [
  { key: 'reset', label: t('plugins.cancelAuthorization'), icon: 'log-out' },
]);

function authorize(server: McpServer): void {
  if (props.pluginId === undefined) return;
  emit('authorize', {
    pluginId: props.pluginId,
    serverName: server.name,
    runtimeName: server.runtimeName,
  });
}

const resetTarget = ref<McpServer>();

function confirmReset(): void {
  const server = resetTarget.value;
  if (server === undefined || props.pluginId === undefined) return;
  resetTarget.value = undefined;
  emit('reset', {
    pluginId: props.pluginId,
    serverName: server.name,
    runtimeName: server.runtimeName,
  });
}
</script>

<template>
  <section v-if="visible" class="plugin-capabilities">
    <div v-if="authorizationError" class="plugin-capabilities__error" role="alert">
      <span>{{ authorizationError }}</span>
      <Button size="xs" variant="secondary" @click="emit('retry')">
        {{ t('plugins.retryAuthorizationStatus') }}
      </Button>
    </div>
    <p v-if="loading" class="plugin-capabilities__loading">{{ t('common.loading') }}</p>
    <div v-else-if="error" class="plugin-capabilities__error" role="alert">
      <span>{{ error }}</span>
      <Button size="xs" variant="secondary" @click="emit('retryCapabilities')">
        {{ t('settings.plugins.retry') }}
      </Button>
    </div>
    <template v-else>
      <section v-if="hasMcpServers" class="plugin-capabilities__group">
        <h5 class="plugin-capabilities__group-title">{{ t('settings.plugins.mcp') }}</h5>
        <ul class="plugin-capabilities__list">
          <ExtensionRow
            v-for="server in capabilities?.mcpServers"
            :key="server.runtimeName"
            as="li"
            variant="static"
            icon="mcp"
            :icon-url="server.iconUrl"
            :title="server.displayName ?? server.name"
            :description="server.description ?? ''"
            :clickable="false"
            :hoverable="false"
            wrap-title
          >
            <template #badge>
              <McpAuthStatusBadge v-if="authVisible(server)" :state="authState(server)!" />
            </template>
            <template v-if="authVisible(server)" #actions>
              <RowMenu
                v-if="isMcpAuthAuthorized(authState(server)) && authState(server)?.phase === 'idle'"
                :items="authorizedMenuItems"
                @select="resetTarget = server"
              />
              <McpAuthActions
                v-else-if="!isMcpAuthAuthorized(authState(server))"
                :action-label="authState(server)?.phase === 'idle' ? t('plugins.authorize') : undefined"
                :authorization-url="authState(server)?.phase === 'waiting' ? authState(server)?.authorizationUrl : undefined"
                :show-cancel="authState(server)?.phase === 'waiting'"
                @action="authorize(server)"
                @cancel="emit('cancel', server.runtimeName)"
              />
            </template>
          </ExtensionRow>
        </ul>
      </section>
      <section v-if="hasSkills" class="plugin-capabilities__group">
        <h5 class="plugin-capabilities__group-title">{{ t('settings.plugins.skills') }}</h5>
        <ul class="plugin-capabilities__list">
          <ExtensionRow
            v-for="skill in capabilities?.skills"
            :key="skill.name"
            as="li"
            variant="static"
            icon="skill"
            :title="skill.displayName ?? skill.name"
            :description="skill.description || t('settings.plugins.skillGuide')"
            :clickable="false"
            :hoverable="false"
            wrap-title
          />
        </ul>
      </section>
    </template>
    <ConfirmDialog
      :open="resetTarget !== undefined"
      :title="t('plugins.cancelAuthorization')"
      :message="resetTarget === undefined
        ? ''
        : t('plugins.resetAuthorizationConfirmMessage', {
            name: resetTarget.displayName ?? resetTarget.name,
          })"
      :confirm-label="t('plugins.cancelAuthorization')"
      variant="danger"
      panel-class="ext-dialog"
      initial-focus="cancel"
      @confirm="confirmReset"
      @cancel="resetTarget = undefined"
    />
  </section>
</template>

<style scoped>
.plugin-capabilities,
.plugin-capabilities__group {
  display: flex;
  flex-direction: column;
}

.plugin-capabilities {
  gap: 32px;
}

.plugin-capabilities__group {
  gap: 8px;
}

.plugin-capabilities__group-title,
.plugin-capabilities__loading,
.plugin-capabilities__error {
  margin: 0;
}

.plugin-capabilities__group-title {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.plugin-capabilities__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.plugin-capabilities__list > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.plugin-capabilities__loading,
.plugin-capabilities__error {
  color: var(--color-text-muted);
  font-size: var(--text-base);
}

.plugin-capabilities__error {
  color: var(--color-danger);
}
</style>
