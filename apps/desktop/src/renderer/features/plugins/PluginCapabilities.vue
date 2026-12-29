<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Skeleton } from '../../ui';
import type { AppPluginCapabilities } from '../../core/api';
import {
  isMcpAuthAuthorized,
  isMcpAuthCancellable,
  isMcpAuthInProgress,
  isMcpAuthVisible,
  type McpAuthorizationTarget,
  type McpAuthorizationViewState,
} from '../../client/composables';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import ExtensionRow from './ExtensionRow.vue';
import McpAuthActions from './McpAuthActions.vue';
import McpAuthLinkButton from './McpAuthLinkButton.vue';
import McpAuthStatusBadge from './McpAuthStatusBadge.vue';
import RowMenu, { type RowMenuItem } from './RowMenu.vue';
import StatusBadge from './StatusBadge.vue';

type McpServer = AppPluginCapabilities['mcpServers'][number];

const props = withDefaults(defineProps<{
  capabilities?: AppPluginCapabilities;
  loading?: boolean;
  error?: string;
  pluginId?: string;
  authorization?: Readonly<Record<string, McpAuthorizationViewState>>;
  authorizationError?: string;
  hooksStatus?: { tone: 'success' | 'muted' | 'danger'; text: string };
  hooksHint?: { kind: 'market' | 'active' | 'disabled' | 'untrusted'; text: string };
}>(), {
  capabilities: undefined,
  loading: false,
  error: undefined,
  pluginId: undefined,
  authorization: () => ({}),
  authorizationError: undefined,
  hooksStatus: undefined,
  hooksHint: undefined,
});

const emit = defineEmits<{
  authorize: [target: McpAuthorizationTarget];
  cancel: [runtimeName: string];
  reset: [target: McpAuthorizationTarget];
  retry: [];
  retryCapabilities: [];
  authorizeLocalProcess: [];
}>();

const { t } = useI18n();
const hasBackend = computed(() => props.capabilities?.backend !== undefined);
const hasMcpServers = computed(() => (props.capabilities?.mcpServers.length ?? 0) > 0);
const hasSkills = computed(() => (props.capabilities?.skills.length ?? 0) > 0);
const hasHooks = computed(() => (props.capabilities?.hooks?.length ?? 0) > 0);
const visible = computed(() =>
  props.loading ||
  props.error !== undefined ||
  props.authorizationError !== undefined ||
  hasBackend.value ||
  hasMcpServers.value ||
  hasSkills.value ||
  hasHooks.value,
);

function authState(server: McpServer): McpAuthorizationViewState | undefined {
  if (props.pluginId === undefined) return undefined;
  return props.authorization[server.runtimeName];
}

function authVisible(server: McpServer): boolean {
  if (props.pluginId === undefined) return false;
  return isMcpAuthVisible(authState(server));
}

function waitingAuthUrl(server: McpServer): string | undefined {
  const state = authState(server);
  return state?.phase === 'waiting' ? state.authorizationUrl : undefined;
}

function authMenuItems(server: McpServer): RowMenuItem[] {
  const state = authState(server);
  const label = t('plugins.cancelAuthorization');
  if (isMcpAuthAuthorized(state) && state?.phase === 'idle') {
    return [{ key: 'reset', label, icon: 'log-out', danger: true }];
  }
  if (isMcpAuthCancellable(state)) {
    return [{ key: 'cancel', label, icon: 'log-out', danger: true }];
  }
  return [];
}

function onAuthMenuSelect(server: McpServer, key: string): void {
  if (key === 'reset') resetTarget.value = server;
  else if (key === 'cancel') emit('cancel', server.runtimeName);
}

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
    <div
      v-if="loading"
      class="plugin-capabilities__group plugin-capabilities__skeleton"
      role="status"
      :aria-label="t('common.loading')"
    >
      <div class="plugin-capabilities__skeleton-title">
        <Skeleton width="48px" height="12px" />
      </div>
      <div class="plugin-capabilities__list">
        <div v-for="row in 3" :key="row" class="plugin-capabilities__skeleton-row">
          <Skeleton width="32px" height="32px" class="plugin-capabilities__skeleton-icon" />
          <div class="plugin-capabilities__skeleton-text">
            <Skeleton width="250px" height="12px" class="plugin-capabilities__skeleton-bar" />
            <Skeleton width="500px" height="10px" class="plugin-capabilities__skeleton-bar" />
          </div>
        </div>
      </div>
    </div>
    <div v-else-if="error" class="plugin-capabilities__error" role="alert">
      <span>{{ error }}</span>
      <Button size="xs" variant="secondary" @click="emit('retryCapabilities')">
        {{ t('settings.plugins.retry') }}
      </Button>
    </div>
    <template v-else>
      <section v-if="hasBackend && capabilities?.backend" class="plugin-capabilities__group">
        <h5 class="plugin-capabilities__group-title">{{ t('settings.plugins.backend') }}</h5>
        <ul class="plugin-capabilities__list">
          <ExtensionRow
            as="li"
            variant="static"
            icon="terminal"
            :title="capabilities.backend.entry"
            :description="t('settings.plugins.backendDesc')"
            :clickable="false"
            :hoverable="false"
            wrap-title
          />
        </ul>
      </section>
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
            :hoverable="authMenuItems(server).length > 0"
            wrap-title
          >
            <template #badge>
              <McpAuthStatusBadge
                v-if="authVisible(server) && !isMcpAuthInProgress(authState(server))"
                :state="authState(server)!"
              />
            </template>
            <template v-if="isMcpAuthInProgress(authState(server))" #detail>
              <span class="plugin-capabilities__auth-progress">
                <McpAuthStatusBadge :state="authState(server)!" />
                <McpAuthLinkButton v-if="waitingAuthUrl(server)" :url="waitingAuthUrl(server)!" />
              </span>
            </template>
            <template v-if="authVisible(server)" #actions>
              <RowMenu
                v-if="authMenuItems(server).length > 0"
                :items="authMenuItems(server)"
                reveal-on-hover
                @select="onAuthMenuSelect(server, $event)"
              />
              <McpAuthActions
                v-if="!isMcpAuthAuthorized(authState(server))"
                :action-label="authState(server)?.phase === 'idle' ? t('plugins.authorize') : undefined"
                @action="authorize(server)"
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
      <section v-if="hasHooks" class="plugin-capabilities__group" data-testid="plugin-hooks-group">
        <div class="plugin-capabilities__hooks-header">
          <div class="plugin-capabilities__hooks-heading">
            <h5 class="plugin-capabilities__group-title">{{ t('settings.plugins.hooks') }}</h5>
            <span class="ext-tag">{{ t('settings.plugins.hooksLocalTag') }}</span>
          </div>
          <StatusBadge v-if="hooksStatus" :tone="hooksStatus.tone" :text="hooksStatus.text" />
        </div>
        <p
          v-if="hooksHint"
          class="plugin-capabilities__hooks-hint"
          :class="{ 'plugin-capabilities__hooks-hint--warning': hooksHint.kind === 'untrusted' }"
        >
          <Icon
            :name="hooksHint.kind === 'untrusted' ? 'alert-triangle' : 'info'"
            size="sm"
            class="plugin-capabilities__hooks-hint-icon"
          />
          <span>{{ hooksHint.text }}</span>
          <Button
            v-if="hooksHint.kind === 'untrusted'"
            size="xs"
            variant="secondary"
            data-testid="plugin-hooks-authorize-btn"
            @click="emit('authorizeLocalProcess')"
          >
            {{ t('settings.plugins.authorizePermissions') }}
          </Button>
        </p>
        <ul class="plugin-capabilities__list">
          <ExtensionRow
            v-for="(hook, index) in capabilities?.hooks"
            :key="`${hook.event}:${hook.matcher ?? ''}:${hook.command}:${index}`"
            as="li"
            variant="static"
            icon="hook"
            :title="hook.event"
            :clickable="false"
            :hoverable="false"
            wrap-title
          >
            <template #badge>
              <span v-if="hook.matcher" class="plugin-capabilities__hook-matcher">{{ hook.matcher }}</span>
              <span class="plugin-capabilities__hook-timeout">
                {{ t('settings.plugins.hooksTimeout', { seconds: hook.timeout ?? 30 }) }}
              </span>
            </template>
            <template #detail>
              <span class="plugin-capabilities__hook-command" :title="hook.command">{{ hook.command }}</span>
            </template>
          </ExtensionRow>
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
.plugin-capabilities__error {
  margin: 0;
}

.plugin-capabilities__group-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.plugin-capabilities__auth-progress {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.plugin-capabilities__hooks-header,
.plugin-capabilities__hooks-heading {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.plugin-capabilities__hooks-header {
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 20px;
}

.plugin-capabilities__hooks-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-capabilities__hooks-hint--warning {
  color: var(--color-warning);
}

.plugin-capabilities__hooks-hint-icon {
  flex: none;
  color: var(--color-text-faint);
}

.plugin-capabilities__hooks-hint--warning .plugin-capabilities__hooks-hint-icon {
  color: var(--color-warning);
}

.plugin-capabilities__hook-timeout {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  white-space: nowrap;
}

.plugin-capabilities__hook-matcher {
  flex: none;
  padding: 0 5px;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  white-space: nowrap;
}

.plugin-capabilities__hook-command {
  display: block;
  overflow: hidden;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.plugin-capabilities__error {
  color: var(--color-danger);
  font-size: var(--text-base);
}

.plugin-capabilities__skeleton-title {
  display: flex;
  align-items: center;
  height: 20px;
}

.plugin-capabilities__skeleton-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  box-sizing: border-box;
}

.plugin-capabilities__skeleton-icon {
  flex: none;
  border-radius: var(--radius-md);
}

.plugin-capabilities__skeleton-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.plugin-capabilities__skeleton-bar {
  max-width: 100%;
}
</style>
