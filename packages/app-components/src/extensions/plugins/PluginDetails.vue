<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon, Link } from '@moonshot-ai/app-ui';
import {
  isKimiCuPermissionMissing,
  isMembershipCreditPlugin,
  isWebBridgeExtensionDisconnected,
  pluginUsesInstalledCapabilities,
  usePlugins,
  useMcpAuthorization,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';
import type { AppPluginCapabilities } from '@moonshot-ai/app-core/api';
import { toast } from '@moonshot-ai/app-client/client';
import ExtensionIcon from '../ExtensionIcon.vue';
import PluginActions from './PluginActions.vue';
import PluginCapabilities from './PluginCapabilities.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';
import { formatPluginVersion } from './pluginPresentation';
import { pluginOriginOf, pluginTargetId, trackExtensionOAuthFinished } from '../extensionsTelemetry';
import { showMcpAuthFailedToast, showMcpResetFailedToast } from '../mcpAuthPresentation';
import '../extensionsRow.css';

const props = withDefaults(defineProps<{
  row: PluginViewModel;
  sourceView: 'marketplace' | 'installed';
  cuPermissionWaiting?: boolean;
}>(), {
  cuPermissionWaiting: false,
});
const emit = defineEmits<{
  installed: [row: PluginViewModel];
  openWebbridgeGuide: [];
  requestCuPermissions: [];
}>();
const { t, locale } = useI18n();
const { loadPluginCapabilities } = usePlugins({ locale });

const originLabel = computed(() => {
  if (props.sourceView === 'installed' && props.row.installedPlugin?.origin === 'custom') {
    return t('settings.plugins.custom');
  }
  if (props.row.official) return t('settings.plugins.official');
  if (props.row.catalogEntry !== undefined) return t('settings.plugins.curated');
  if (props.row.installedPlugin?.origin === 'marketplace') {
    return t('settings.plugins.marketplaceGroup');
  }
  return t('settings.plugins.custom');
});
const officialBadge = computed(() => originLabel.value === t('settings.plugins.official'));
const membershipPlugin = computed(() => isMembershipCreditPlugin(props.row));
const installedVersion = computed(() => props.row.installedPlugin?.version);
const catalogVersion = computed(() => props.row.catalogEntry?.version ?? props.row.capability?.version);
const updateVersionLabel = computed(() => {
  if (
    props.row.updateAvailable &&
    installedVersion.value &&
    catalogVersion.value &&
    installedVersion.value !== catalogVersion.value
  ) {
    return t('extensions.updateToVersion', { version: formatPluginVersion(catalogVersion.value) });
  }
  return '';
});
const currentVersionLabel = computed(() => {
  const current = installedVersion.value ?? catalogVersion.value;
  return current ? formatPluginVersion(current) : '';
});
const hasTagline = computed(() => Boolean(props.row.shortDescription && props.row.shortDescription !== '-'));
const localPath = computed(() => {
  const plugin = props.row.installedPlugin;
  if (plugin?.origin !== 'custom' || plugin.source !== 'local-path' || !plugin.originalSource) return '';
  return plugin.originalSource.replace(/^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^/\\]+(?=[/\\]|$)/, '~');
});
const webBridgeDisconnected = computed(() => isWebBridgeExtensionDisconnected(props.row));
const cuPermissionMissing = computed(() => isKimiCuPermissionMissing(props.row));
const needsConfig = computed(() => webBridgeDisconnected.value || cuPermissionMissing.value);

function onConfigure(): void {
  if (webBridgeDisconnected.value) {
    emit('openWebbridgeGuide');
    return;
  }
  emit('requestCuPermissions');
}

const capabilities = ref<AppPluginCapabilities>();
const capabilitiesLoading = ref(false);
const capabilitiesError = ref<string>();
let capabilitiesGeneration = 0;
const capabilitiesKey = computed(() =>
  [
    props.row.id,
    props.row.installedPlugin?.id ?? '',
    props.row.installedPlugin?.version ?? '',
    props.row.catalogEntry?.version ?? '',
    props.sourceView,
    locale.value,
  ].join(':'),
);

async function loadCapabilities(): Promise<void> {
  const generation = ++capabilitiesGeneration;
  capabilitiesLoading.value = true;
  capabilitiesError.value = undefined;
  capabilities.value = undefined;
  try {
    const result = await loadPluginCapabilities(props.row, props.sourceView);
    if (generation === capabilitiesGeneration) capabilities.value = result;
  } catch (error) {
    if (generation !== capabilitiesGeneration) return;
    capabilitiesError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (generation === capabilitiesGeneration) capabilitiesLoading.value = false;
  }
}

watch(capabilitiesKey, loadCapabilities, { immediate: true });

const {
  states: authorization,
  refresh: refreshAuthorization,
  authorize,
  cancel,
  reset,
} = useMcpAuthorization();
const pluginId = computed(() =>
  pluginUsesInstalledCapabilities(props.row, props.sourceView)
    ? props.row.installedPlugin!.id
    : undefined,
);
const authorizationRefreshError = ref<string>();
const authorizationError = computed(() =>
  authorizationRefreshError.value ??
  (pluginId.value === undefined ? undefined : authorization[pluginId.value]?.discoveryError),
);

async function refreshAuthorizationStatuses(): Promise<void> {
  authorizationRefreshError.value = undefined;
  if (pluginId.value === undefined) return;
  try {
    await refreshAuthorization(pluginId.value);
  } catch (error) {
    authorizationRefreshError.value = error instanceof Error ? error.message : String(error);
  }
}

watch([pluginId, () => props.row.installedPlugin?.version], () => {
  void refreshAuthorizationStatuses();
}, { immediate: true });

const pendingAuthTarget = ref<Parameters<typeof authorize>[0]>();

function settlePendingAuth(): void {
  const target = pendingAuthTarget.value;
  if (target === undefined) return;
  const state = authorization[target.runtimeName];
  if (state === undefined || state.phase !== 'idle') return;
  pendingAuthTarget.value = undefined;
  const outcome = state.status === 'oauth-authorized' && state.error === undefined
    ? 'ok'
    : state.error !== undefined
      ? 'error'
      : state.cancelled === true
        ? 'cancelled'
        : undefined;
  if (outcome === undefined) return;
  trackExtensionOAuthFinished({
    objectType: 'plugin',
    entry: 'detail_button',
    targetId: pluginTargetId(props.row),
    origin: pluginOriginOf(props.row),
    outcome,
  });
  if (outcome === 'ok') {
    toast({
      layout: 'bar',
      mode: 'replace',
      variant: 'success',
      title: t('extensions.authorizedToast', { name: 'name' in target ? target.name : target.serverName }),
      duration: 3_000,
    });
    return;
  }
  showMcpAuthFailedToast(t);
}

watch(
  () => {
    const key = pendingAuthTarget.value?.runtimeName;
    const state = key === undefined ? undefined : authorization[key];
    return state === undefined ? '' : `${state.status ?? ''}:${state.phase}:${state.error ?? ''}:${state.cancelled === true}`;
  },
  settlePendingAuth,
);

async function onAuthorize(target: Parameters<typeof authorize>[0]): Promise<void> {
  pendingAuthTarget.value = target;
  await authorize(target);
  settlePendingAuth();
}

async function onResetAuthorization(target: Parameters<typeof reset>[0]): Promise<void> {
  await reset(target);
  const error = authorization[target.runtimeName]?.error;
  if (error !== undefined) showMcpResetFailedToast(t, error);
}
</script>

<template>
  <section class="plugin-details">
    <div class="plugin-details__hero">
      <ExtensionIcon :src="row.iconUrl" size="lg" />
      <div class="plugin-details__identity">
        <div class="plugin-details__name-line">
          <h4 class="plugin-details__name">{{ row.displayName }}</h4>
          <Badge
            size="sm"
            variant="neutral"
            class="plugin-details__origin-badge"
            :class="{ 'plugin-details__badge--official': officialBadge }"
          >
            {{ originLabel }}
          </Badge>
          <PluginMembershipBadge v-if="membershipPlugin" />
          <Badge
            v-if="updateVersionLabel"
            size="sm"
            variant="neutral"
            class="plugin-details__origin-badge plugin-details__version"
          >
            {{ updateVersionLabel }}
          </Badge>
          <Badge
            v-if="row.installedPlugin?.managed"
            size="sm"
            variant="neutral"
            class="plugin-details__origin-badge"
            :title="t('settings.plugins.managedReadonly')"
          >
            {{ t('settings.plugins.managed') }}
          </Badge>
          <span v-if="needsConfig" class="ext-status-badge ext-status-badge--warning">
            <span class="ext-status-badge__dot" aria-hidden="true" />
            <span>{{ t('extensions.pendingConfig') }}</span>
          </span>
        </div>
        <p v-if="hasTagline" class="plugin-details__tagline">{{ row.shortDescription }}</p>
        <p v-else-if="localPath" class="plugin-details__tagline plugin-details__path">{{ localPath }}</p>
      </div>
      <PluginActions
        :row="row"
        surface="detail"
        :has-action="needsConfig"
        @installed="emit('installed', $event)"
      >
        <template v-if="needsConfig" #action>
          <Button
            size="xs"
            variant="secondary"
            :loading="cuPermissionMissing && cuPermissionWaiting"
            @click="onConfigure"
          >
            {{ t('extensions.configure') }}
          </Button>
        </template>
      </PluginActions>
    </div>

    <PluginStatus :row="row" />

    <div class="plugin-details__content">
      <section v-if="row.longDescription || row.catalogEntry?.homepage" class="plugin-details__section">
        <h4 class="plugin-details__section-title">{{ t('settings.plugins.introduction') }}</h4>
        <p v-if="row.longDescription" class="plugin-details__description">{{ row.longDescription }}</p>
        <Link
          v-if="row.catalogEntry?.homepage"
          :href="row.catalogEntry.homepage"
          external
          variant="muted"
          class="plugin-details__homepage"
        >
          {{ t('settings.plugins.homepage') }}
          <Icon name="external-link" size="sm" />
        </Link>
      </section>
      <section v-if="currentVersionLabel" class="plugin-details__section">
        <h4 class="plugin-details__section-title">{{ t('settings.plugins.version') }}</h4>
        <p class="plugin-details__description plugin-details__current-version">{{ currentVersionLabel }}</p>
      </section>
      <PluginCapabilities
        :capabilities="capabilities"
        :loading="capabilitiesLoading"
        :error="capabilitiesError"
        :plugin-id="pluginId"
        :authorization="authorization"
        :authorization-error="authorizationError"
        @authorize="onAuthorize"
        @cancel="cancel"
        @reset="onResetAuthorization"
        @retry="refreshAuthorizationStatuses"
        @retry-capabilities="loadCapabilities"
      />
    </div>
  </section>
</template>

<style scoped>
.plugin-details {
  display: flex;
  flex-direction: column;
  -webkit-user-select: text;
  user-select: text;
}

.plugin-details__name,
.plugin-details__description,
.plugin-details__section-title {
  margin: 0;
}

.plugin-details__hero {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-4);
  margin-bottom: 40px;
}

.plugin-details__hero > :deep(.plugin-actions) {
  flex: none;
  padding: 0;
}

.plugin-details__identity {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.plugin-details__name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.plugin-details__name {
  color: var(--color-text);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
}

.plugin-details__origin-badge {
  flex: none;
  height: auto;
  padding: 1px 4px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  white-space: nowrap;
}

.plugin-details__tagline {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.plugin-details__path {
  color: var(--color-text-faint);
}

.plugin-details__content,
.plugin-details__section {
  display: flex;
  flex-direction: column;
}

.plugin-details__content {
  gap: 32px;
}

.plugin-details__section {
  gap: 12px;
}

.plugin-details__section-title {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.plugin-details__description {
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
  white-space: pre-wrap;
}

.plugin-details__homepage {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: var(--space-1);
}

.plugin-details > :deep(.plugin-status) {
  padding: 0 0 var(--space-4);
}
</style>
