<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, Link, Spinner } from '@moonshot-ai/app-ui';
import {
  isKimiCuMacCapability,
  isKimiCuPermissionMissing,
  isMembershipCreditPlugin,
  isWebBridgeExtensionDisconnected,
  pluginUsesInstalledCapabilities,
  readKimiCuPermissions,
  usePlugins,
  useMcpAuthorization,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';
import type { AppPluginCapabilities } from '@moonshot-ai/app-core/api';
import ExtensionIcon from '../ExtensionIcon.vue';
import PluginActions from './PluginActions.vue';
import PluginCapabilities from './PluginCapabilities.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';
import { formatPluginVersion } from './pluginPresentation';

const props = withDefaults(defineProps<{
  row: PluginViewModel;
  sourceView: 'marketplace' | 'installed';
  cuPermissionWaiting?: boolean;
  breadcrumbRoot?: string;
}>(), {
  cuPermissionWaiting: false,
  breadcrumbRoot: undefined,
});
const emit = defineEmits<{
  back: [];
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
const breadcrumbSection = computed(() =>
  props.sourceView === 'installed' ? t('extensions.installed') : t('extensions.marketplace'),
);
const officialBadge = computed(() => originLabel.value === t('settings.plugins.official'));
const membershipPlugin = computed(() => isMembershipCreditPlugin(props.row));
const installedVersion = computed(() => props.row.installedPlugin?.version);
const catalogVersion = computed(() => props.row.catalogEntry?.version ?? props.row.capability?.version);
const versionLabel = computed(() => {
  if (
    props.row.updateAvailable &&
    installedVersion.value &&
    catalogVersion.value &&
    installedVersion.value !== catalogVersion.value
  ) {
    return `${formatPluginVersion(installedVersion.value)} → ${formatPluginVersion(catalogVersion.value)}`;
  }
  const current = installedVersion.value ?? catalogVersion.value;
  return current ? formatPluginVersion(current) : '';
});
const showWebBridgeBadge = computed(() => isWebBridgeExtensionDisconnected(props.row));
const showCuWaitingBadge = computed(() =>
  props.cuPermissionWaiting &&
  isKimiCuMacCapability(props.row) &&
  props.row.installedPlugin?.enabled === true &&
  !readKimiCuPermissions(props.row).granted,
);
const showCuPermissionBadge = computed(() =>
  !showCuWaitingBadge.value && isKimiCuPermissionMissing(props.row),
);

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
</script>

<template>
  <section class="plugin-details">
    <header class="plugin-details__header">
      <button
        type="button"
        class="plugin-details__back"
        :aria-label="t('settings.plugins.back')"
        @click="emit('back')"
      >
        <Icon name="chevron-left" size="sm" />
        <span>{{ props.breadcrumbRoot ?? t('extensions.title') }}</span>
      </button>
      <h3 class="plugin-details__title">
        <span class="plugin-details__sep">{{ ' / ' }}</span>
        <button type="button" class="plugin-details__crumb" @click="emit('back')">{{ breadcrumbSection }}</button>
        <span class="plugin-details__sep">{{ ' / ' }}</span>
        <span class="plugin-details__current">{{ row.displayName }}</span>
      </h3>
    </header>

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
            v-if="versionLabel"
            size="sm"
            variant="neutral"
            class="plugin-details__origin-badge plugin-details__version"
          >
            {{ versionLabel }}
          </Badge>
          <Badge
            v-if="row.installedPlugin?.managed"
            size="sm"
            variant="info"
            :title="t('settings.plugins.managedReadonly')"
          >
            {{ t('settings.plugins.managed') }}
          </Badge>
          <button
            v-if="showWebBridgeBadge"
            type="button"
            class="plugin-details__status-badge"
            @click="emit('openWebbridgeGuide')"
          >
            <Badge size="sm" variant="warning">
              {{ t('settings.plugins.webbridgeDisconnected') }}
            </Badge>
          </button>
          <Badge
            v-else-if="showCuWaitingBadge"
            size="sm"
            variant="warning"
            class="plugin-details__status-waiting"
          >
            <Spinner size="sm" />
            {{ t('settings.plugins.cuPermissionWaiting') }}
          </Badge>
          <button
            v-else-if="showCuPermissionBadge"
            type="button"
            class="plugin-details__status-badge"
            @click="emit('requestCuPermissions')"
          >
            <Badge size="sm" variant="warning">
              {{ t('settings.plugins.cuPermissionMissing') }}
            </Badge>
          </button>
        </div>
        <p v-if="row.shortDescription" class="plugin-details__tagline">{{ row.shortDescription }}</p>
        <p v-if="row.capability?.supported === false" class="plugin-details__unsupported">
          {{ t('settings.plugins.unsupported') }}
        </p>
      </div>
      <PluginActions :row="row" @installed="emit('installed', $event)" />
    </div>

    <PluginStatus :row="row" hide-unsupported />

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
      <PluginCapabilities
        :capabilities="capabilities"
        :loading="capabilitiesLoading"
        :error="capabilitiesError"
        :plugin-id="pluginId"
        :authorization="authorization"
        :authorization-error="authorizationError"
        @authorize="authorize"
        @cancel="cancel"
        @reset="reset"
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

.plugin-details__header {
  position: sticky;
  top: -24px;
  z-index: var(--z-sticky);
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 26px;
  margin-top: -24px;
  margin-bottom: 0;
  padding-top: 24px;
  padding-bottom: 16px;
  background: var(--color-bg);
  box-sizing: content-box;
}

.plugin-details__back,
.plugin-details__crumb {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  cursor: pointer;
}

.plugin-details__back:hover,
.plugin-details__crumb:hover {
  color: var(--color-text);
}

.plugin-details__title,
.plugin-details__name,
.plugin-details__description,
.plugin-details__section-title {
  margin: 0;
}

.plugin-details__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: 20px;
}

.plugin-details__sep {
  color: var(--color-text-faint);
}

.plugin-details__current {
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-details__hero {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-4);
  margin-bottom: 32px;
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

.plugin-details__version {
  font-variant-numeric: tabular-nums;
}

.plugin-details__status-badge {
  display: inline-flex;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: transparent;
  cursor: pointer;
}

.plugin-details__status-badge:hover :deep(.ui-badge) {
  border-color: var(--color-warning);
}

.plugin-details__status-badge:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.plugin-details__status-waiting {
  gap: var(--space-1);
}

.plugin-details__tagline {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.plugin-details__unsupported {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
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
