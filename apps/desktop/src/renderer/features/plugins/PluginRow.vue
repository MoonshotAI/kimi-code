<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isMembershipCreditPlugin, type PluginViewModel, type PluginRowStatusBadge } from '../../client/composables';
import ExtensionRow from './ExtensionRow.vue';
import McpAuthActions from './McpAuthActions.vue';
import PluginActions from './PluginActions.vue';
import PluginMaintainersInline from './PluginMaintainersInline.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';
import StatusBadge from './StatusBadge.vue';

const props = defineProps<{
  row: PluginViewModel;
  statusBadge?: PluginRowStatusBadge;
  actionLabel?: string;
  actionBusy?: boolean;
  authorizationUrl?: string;
  showCancel?: boolean;
  flat?: boolean;
  grid?: boolean;
  marketplace?: boolean;
  highlight?: string;
}>();
const emit = defineEmits<{
  details: [];
  installed: [row: PluginViewModel];
  action: [];
  cancelAction: [];
}>();
const { t } = useI18n();

const variant = computed(() => (props.grid ? 'grid' : props.flat ? 'flat' : 'card'));
const version = computed(() =>
  props.row.installedPlugin?.version ?? props.row.catalogEntry?.version ?? props.row.capability?.version,
);
const description = computed(() =>
  props.row.shortDescription && props.row.shortDescription !== '-' ? props.row.shortDescription : '',
);
const hasMaintainers = computed(
  () =>
    (props.row.maintainerProfiles?.length ?? 0) > 0 || (props.row.maintainers?.length ?? 0) > 0,
);
const membershipPlugin = computed(() => isMembershipCreditPlugin(props.row));
const hasTrailingAction = computed(() =>
  Boolean(props.actionLabel || props.authorizationUrl || props.showCancel),
);
const actionsSurface = computed(() => (props.marketplace === true ? 'marketplace' : 'installed'));
</script>

<template>
  <ExtensionRow
    :variant="variant"
    :icon-url="row.iconUrl"
    :title="row.displayName"
    :highlight="highlight"
    :description="description"
    :marketplace="marketplace"
    :hoverable="flat || grid"
    :row-id="row.id"
    @select="emit('details')"
  >
    <template #badge>
      <PluginMembershipBadge v-if="membershipPlugin" />
      <span
        v-if="row.installedPlugin?.managed"
        class="ext-tag"
        :title="t('settings.plugins.managedReadonly')"
      >
        {{ t('settings.plugins.managed') }}
      </span>
      <span v-if="version && !flat" class="plugin-row__version">{{ version }}</span>
      <StatusBadge
        v-if="statusBadge"
        :tone="statusBadge.tone"
        :text="statusBadge.text"
        :loading="statusBadge.loading"
      />
    </template>
    <template v-if="hasMaintainers" #meta>
      <PluginMaintainersInline
        :profiles="row.maintainerProfiles"
        :names="row.maintainers"
        variant="row"
      />
    </template>
    <template #actions>
      <PluginActions
        :row="row"
        :surface="actionsSurface"
        :has-action="hasTrailingAction"
        @details="emit('details')"
        @installed="emit('installed', $event)"
      >
        <template v-if="hasTrailingAction || $slots.actions" #action>
          <span class="plugin-row__trailing">
            <slot name="actions" />
            <McpAuthActions
              :action-label="actionLabel"
              :busy="actionBusy"
              :authorization-url="authorizationUrl"
              :show-cancel="showCancel"
              @action="emit('action')"
              @cancel="emit('cancelAction')"
            />
          </span>
        </template>
      </PluginActions>
    </template>
    <template #footer>
      <PluginStatus :row="row" />
    </template>
  </ExtensionRow>
</template>

<style scoped>
.plugin-row__version {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.plugin-row__trailing {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  align-self: center;
}
</style>
