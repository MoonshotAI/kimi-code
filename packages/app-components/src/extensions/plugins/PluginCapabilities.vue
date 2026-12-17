<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon } from '@moonshot-ai/app-ui';
import type { AppPluginCapabilities } from '@moonshot-ai/app-core/api';
import type {
  McpAuthorizationTarget,
  McpAuthorizationViewState,
} from '@moonshot-ai/app-client/composables';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
import McpAuthStatusBadge from '../McpAuthStatusBadge.vue';
import { isMcpAuthAuthorized, isMcpAuthVisible } from '../mcpAuthPresentation';
import '../extensionsRow.css';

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
const failedMcpIconUrls = ref(new Set<string>());

watch(() => props.capabilities, () => {
  failedMcpIconUrls.value = new Set();
});

function showMcpIcon(server: McpServer): boolean {
  return server.iconUrl !== undefined && !failedMcpIconUrls.value.has(server.iconUrl);
}

function markMcpIconFailed(server: McpServer): void {
  if (server.iconUrl === undefined) return;
  const next = new Set(failedMcpIconUrls.value);
  next.add(server.iconUrl);
  failedMcpIconUrls.value = next;
}

function authState(server: McpServer): McpAuthorizationViewState | undefined {
  if (props.pluginId === undefined) return undefined;
  return props.authorization[server.runtimeName];
}

function authVisible(server: McpServer): boolean {
  if (props.pluginId === undefined) return false;
  return isMcpAuthVisible(authState(server));
}

const authorizedMenuItems = computed<ExtensionRowMenuItem[]>(() => [
  { key: 'reset', label: t('extensions.cancelAuthorization'), icon: 'log-out' },
]);

function authorize(server: McpServer): void {
  if (props.pluginId === undefined) return;
  emit('authorize', {
    pluginId: props.pluginId,
    serverName: server.name,
    runtimeName: server.runtimeName,
  });
}

function openAuthorizationUrl(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

const resetTarget = ref<McpServer>();

function reset(server: McpServer): void {
  resetTarget.value = server;
}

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
        {{ t('extensions.retryAuthorizationStatus') }}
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
          <li v-for="server in capabilities?.mcpServers" :key="server.runtimeName" class="plugin-capabilities__item">
            <img
              v-if="showMcpIcon(server)"
              class="plugin-capabilities__icon"
              :src="server.iconUrl"
              alt=""
              aria-hidden="true"
              @error="markMcpIconFailed(server)"
            >
            <div v-else class="plugin-capabilities__icon plugin-capabilities__icon--default">
              <Icon name="mcp" size="sm" />
            </div>
            <div class="plugin-capabilities__text">
              <div class="plugin-capabilities__identity">
                <strong class="plugin-capabilities__name">{{ server.displayName ?? server.name }}</strong>
                <McpAuthStatusBadge v-if="authVisible(server)" :state="authState(server)!" />
              </div>
              <div class="plugin-capabilities__detail">
                <span v-if="server.description" class="plugin-capabilities__description">{{ server.description }}</span>
              </div>
            </div>
            <div v-if="authVisible(server)" class="plugin-capabilities__actions">
              <ExtensionRowMenu
                v-if="isMcpAuthAuthorized(authState(server)) && authState(server)?.phase === 'idle'"
                :items="authorizedMenuItems"
                @select="reset(server)"
              />
              <template v-else-if="!isMcpAuthAuthorized(authState(server))">
                <Button
                  v-if="authState(server)?.phase === 'waiting' && authState(server)?.authorizationUrl !== undefined"
                  size="xs"
                  variant="secondary"
                  class="plugin-capabilities__authorization-link"
                  @click="openAuthorizationUrl(authState(server)!.authorizationUrl!)"
                >
                  {{ t('extensions.openAuthorizationLink') }}
                </Button>
                <Button
                  v-if="authState(server)?.phase === 'waiting'"
                  size="xs"
                  variant="secondary"
                  @click="emit('cancel', server.runtimeName)"
                >
                  {{ t('extensions.cancelAuthorization') }}
                </Button>
                <Button
                  v-else-if="authState(server)?.phase === 'idle'"
                  size="xs"
                  variant="secondary"
                  @click="authorize(server)"
                >
                  {{ t('extensions.authorize') }}
                </Button>
              </template>
            </div>
          </li>
        </ul>
      </section>
      <section v-if="hasSkills" class="plugin-capabilities__group">
        <h5 class="plugin-capabilities__group-title">{{ t('settings.plugins.skills') }}</h5>
        <ul class="plugin-capabilities__list">
          <li v-for="skill in capabilities?.skills" :key="skill.name" class="plugin-capabilities__item">
            <div class="plugin-capabilities__icon plugin-capabilities__icon--default">
              <Icon name="skill" size="sm" />
            </div>
            <div class="plugin-capabilities__text">
              <strong class="plugin-capabilities__name">{{ skill.displayName ?? skill.name }}</strong>
              <span class="plugin-capabilities__description">{{ skill.description || t('settings.plugins.skillGuide') }}</span>
            </div>
          </li>
        </ul>
      </section>
    </template>
    <ConfirmDialog
      :open="resetTarget !== undefined"
      :title="t('extensions.cancelAuthorization')"
      :message="resetTarget === undefined
        ? ''
        : t('extensions.resetAuthorizationConfirmMessage', {
            name: resetTarget.displayName ?? resetTarget.name,
          })"
      :confirm-label="t('extensions.cancelAuthorization')"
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

.plugin-capabilities__item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-height: 64px;
  padding: 12px 0;
  box-sizing: border-box;
  background: transparent;
}

.plugin-capabilities__icon {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  object-fit: contain;
  box-sizing: border-box;
}

.plugin-capabilities__icon--default {
  display: flex;
  align-items: center;
  justify-content: center;
  border: var(--p-hairline) solid var(--color-line);
  background: transparent;
  color: var(--color-text-muted);
}

.plugin-capabilities__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.plugin-capabilities__identity {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  line-height: 20px;
}

.plugin-capabilities__name {
  min-width: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.plugin-capabilities__detail {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.plugin-capabilities__description {
  min-width: 0;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-capabilities__actions {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-left: 12px;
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
