<script setup lang="ts">
import { computed, toRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Link } from '../../ui';
import {
  usePlugins,
  useMcpAuthorization,
  usePluginDetailsView,
  type PluginSourceView,
  type PluginViewModel,
} from '../../client/composables';
import ItemIcon from './ItemIcon.vue';
import PluginActions from './PluginActions.vue';
import PluginBrokenBadge from './PluginBrokenBadge.vue';
import PluginCapabilities from './PluginCapabilities.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';
import PluginUiGovernanceSection from './PluginUiGovernanceSection.vue';
import StatusBadge from './StatusBadge.vue';
import './pluginsRow.css';

const props = withDefaults(defineProps<{
  row: PluginViewModel;
  sourceView: PluginSourceView;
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
const plugins = usePlugins({ locale });
const authorization = useMcpAuthorization();

const {
  originLabel,
  authorLabel,
  membershipPlugin,
  currentVersionLabel,
  hasTagline,
  localPath,
  homepageUrl,
  cuPermissionMissing,
  needsConfig,
  showPendingConfig,
  onConfigure,
  capabilities,
  capabilitiesLoading,
  capabilitiesError,
  loadCapabilities,
  pluginId,
  authorizationStates,
  authorizationError,
  refreshAuthorizationStatuses,
  onAuthorize,
  onCancelAuthorization,
  onResetAuthorization,
} = usePluginDetailsView({
  row: toRef(props, 'row'),
  sourceView: toRef(props, 'sourceView'),
  locale,
  plugins,
  authorization,
  onOpenWebbridgeGuide: () => emit('openWebbridgeGuide'),
  onRequestCuPermissions: () => emit('requestCuPermissions'),
});

const metaSegments = computed(() => {
  const parts: string[] = [];
  if (currentVersionLabel.value) parts.push(currentVersionLabel.value);
  if (authorLabel.value) parts.push(authorLabel.value);
  if (localPath.value) parts.push(localPath.value);
  else if (originLabel.value) parts.push(originLabel.value);
  return parts;
});
</script>

<template>
  <section class="plugin-details">
    <div class="plugin-details__hero">
      <ItemIcon :src="row.iconUrl" size="lg" />
      <div class="plugin-details__identity">
        <div class="plugin-details__name-line">
          <h4 class="plugin-details__name">{{ row.displayName }}</h4>
          <PluginBrokenBadge v-if="row.installedPlugin?.state === 'error'" />
          <PluginMembershipBadge v-if="!row.installedPlugin && membershipPlugin" />
          <StatusBadge v-if="showPendingConfig" tone="warning" :text="t('plugins.pendingConfig')" />
        </div>
        <p v-if="hasTagline" class="plugin-details__tagline">{{ row.shortDescription }}</p>
        <div
          v-if="metaSegments.length > 0 || homepageUrl"
          class="plugin-details__meta"
          data-testid="plugin-details-meta"
        >
          <template v-for="(segment, index) in metaSegments" :key="`${index}:${segment}`">
            <span v-if="index > 0" class="plugin-details__meta-sep" aria-hidden="true">·</span>
            <span class="plugin-details__meta-item">{{ segment }}</span>
          </template>
          <template v-if="homepageUrl">
            <span v-if="metaSegments.length > 0" class="plugin-details__meta-sep" aria-hidden="true">·</span>
            <Link
              :href="homepageUrl"
              external
              variant="muted"
              class="plugin-details__homepage"
            >
              {{ t('settings.plugins.homepage') }}
              <Icon name="external-link" size="sm" />
            </Link>
          </template>
        </div>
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
            {{ t('plugins.configure') }}
          </Button>
        </template>
      </PluginActions>
    </div>

    <PluginStatus :row="row" />

    <div class="plugin-details__content">
      <section v-if="row.longDescription" class="plugin-details__section">
        <h4 class="plugin-details__section-title">{{ t('settings.plugins.introduction') }}</h4>
        <p class="plugin-details__description">{{ row.longDescription }}</p>
      </section>
      <PluginUiGovernanceSection v-if="row.installedPlugin" :row="row" />
      <PluginCapabilities
        :capabilities="capabilities"
        :loading="capabilitiesLoading"
        :error="capabilitiesError"
        :plugin-id="pluginId"
        :authorization="authorizationStates"
        :authorization-error="authorizationError"
        @authorize="onAuthorize"
        @cancel="onCancelAuthorization"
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
  align-items: flex-start;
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

.plugin-details__tagline {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.plugin-details__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-details__meta-sep {
  color: var(--color-text-quaternary);
}

.plugin-details__homepage {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-details__content,
.plugin-details__section {
  display: flex;
  flex-direction: column;
}

.plugin-details__content {
  gap: 28px;
}

.plugin-details__section {
  gap: 10px;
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
  line-height: 22px;
  white-space: pre-wrap;
}

.plugin-details > :deep(.plugin-status) {
  padding: 0 0 var(--space-4);
}
</style>
