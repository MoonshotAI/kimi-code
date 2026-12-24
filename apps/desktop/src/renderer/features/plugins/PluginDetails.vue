<script setup lang="ts">
import { computed, toRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon, Link } from '../../ui';
import {
  usePlugins,
  useMcpAuthorization,
  usePluginDetailsView,
  type PluginSourceView,
  type PluginViewModel,
} from '../../client/composables';
import ItemIcon from './ItemIcon.vue';
import PluginActions from './PluginActions.vue';
import PluginCapabilities from './PluginCapabilities.vue';
import PluginMaintainersInline from './PluginMaintainersInline.vue';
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
  officialBadge,
  membershipPlugin,
  updateVersionLabel,
  currentVersionLabel,
  hasTagline,
  localPath,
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

const hasMaintainers = computed(
  () =>
    (props.row.maintainerProfiles?.length ?? 0) > 0 || (props.row.maintainers?.length ?? 0) > 0,
);
</script>
<template>
  <section class="plugin-details">
    <div class="plugin-details__hero">
      <ItemIcon :src="row.iconUrl" size="lg" />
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
          <StatusBadge v-if="showPendingConfig" tone="warning" :text="t('plugins.pendingConfig')" />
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
            {{ t('plugins.configure') }}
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
      <div v-if="currentVersionLabel || hasMaintainers" class="plugin-details__meta-row">
        <section v-if="currentVersionLabel" class="plugin-details__section">
          <h4 class="plugin-details__section-title">{{ t('settings.plugins.version') }}</h4>
          <p class="plugin-details__description plugin-details__current-version">{{ currentVersionLabel }}</p>
        </section>
        <section v-if="hasMaintainers" class="plugin-details__section">
          <h4 class="plugin-details__section-title">{{ t('settings.plugins.maintainers') }}</h4>
          <PluginMaintainersInline
            class="plugin-details__maintainers"
            :profiles="row.maintainerProfiles"
            :names="row.maintainers"
            variant="detail"
          />
        </section>
      </div>
      <PluginUiGovernanceSection v-if="row.installedPlugin && !row.installedPlugin.managed" :row="row" />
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

.plugin-details__meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  column-gap: 48px;
  row-gap: 20px;
}

.plugin-details__meta-row > .plugin-details__section {
  min-width: 0;
}

.plugin-details__maintainers {
  overflow-wrap: anywhere;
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
