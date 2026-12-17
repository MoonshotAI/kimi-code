<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Spinner } from '@moonshot-ai/app-ui';
import { isMembershipCreditPlugin, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import ExtensionIcon from '../ExtensionIcon.vue';
import { splitHighlightParts } from '../highlightMatch';
import PluginActions from './PluginActions.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';
import type { PluginRowStatusBadge } from './usePluginRowStates';
import '../extensionsRow.css';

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

const version = computed(() =>
  props.row.installedPlugin?.version ?? props.row.catalogEntry?.version ?? props.row.capability?.version,
);
const description = computed(() =>
  props.row.shortDescription && props.row.shortDescription !== '-' ? props.row.shortDescription : '',
);
const membershipPlugin = computed(() => isMembershipCreditPlugin(props.row));
const nameParts = computed(() => splitHighlightParts(props.row.displayName, props.highlight ?? ''));
const hasTrailingAction = computed(() =>
  Boolean(props.actionLabel || props.authorizationUrl || props.showCancel),
);
const actionsSurface = computed(() => (props.marketplace === true ? 'marketplace' : 'installed'));

function openAuthorizationUrl(): void {
  if (props.authorizationUrl !== undefined) window.open(props.authorizationUrl, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <article
    class="plugin-row"
    :class="{
      'plugin-row--flat': flat,
      'plugin-row--grid': grid,
      'ext-market-row': marketplace,
    }"
  >
    <div class="plugin-row__body">
      <div class="plugin-row__summary" :class="{ 'ext-row-hover': flat || grid }">
        <button
          type="button"
          class="plugin-row__main"
          :data-plugin-row="row.id"
          @click="emit('details')"
        >
          <ExtensionIcon :src="row.iconUrl" :size="flat ? 'sm' : 'md'" />
          <span class="plugin-row__text">
            <span class="plugin-row__title">
              <span class="plugin-row__name">
                <template v-for="(part, index) in nameParts" :key="index">
                  <span v-if="part.match" class="plugin-row__match">{{ part.text }}</span>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
              <PluginMembershipBadge v-if="membershipPlugin" />
              <span
                v-if="row.installedPlugin?.managed"
                class="ext-tag"
                :title="t('settings.plugins.managedReadonly')"
              >
                {{ t('settings.plugins.managed') }}
              </span>
              <span v-if="version && !flat" class="plugin-row__version">{{ version }}</span>
              <span
                v-if="statusBadge"
                class="ext-status-badge"
                :class="`ext-status-badge--${statusBadge.tone}`"
              >
                <Spinner v-if="statusBadge.loading" size="sm" />
                <span v-else class="ext-status-badge__dot" aria-hidden="true" />
                <span>{{ statusBadge.text }}</span>
              </span>
            </span>
            <span v-if="description" class="plugin-row__description">
              <span class="plugin-row__ellipsis">{{ description }}</span>
            </span>
          </span>
        </button>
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
              <Button
                v-if="authorizationUrl"
                size="xs"
                variant="secondary"
                @click="openAuthorizationUrl"
              >
                {{ t('extensions.openAuthorizationLink') }}
              </Button>
              <Button
                v-if="showCancel"
                size="xs"
                variant="secondary"
                @click="emit('cancelAction')"
              >
                {{ t('extensions.cancelAuthorization') }}
              </Button>
              <Button
                v-else-if="actionLabel"
                size="xs"
                variant="secondary"
                :loading="actionBusy"
                @click="emit('action')"
              >
                {{ actionLabel }}
              </Button>
            </span>
          </template>
        </PluginActions>
      </div>
      <PluginStatus :row="row" />
    </div>
  </article>
</template>

<style scoped>
.plugin-row {
  background: transparent;
}

.plugin-row__summary {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 68px;
}

.plugin-row__main {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  flex: 1;
  min-width: 0;
  align-self: stretch;
  padding: var(--space-4);
  border: none;
  background: transparent;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
}

.plugin-row__text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.plugin-row__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  line-height: 20px;
}

.plugin-row__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.plugin-row__match {
  color: var(--color-link);
}

.plugin-row__version {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.plugin-row__description {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-row__ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-row__trailing {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  align-self: center;
}

.plugin-row--flat .plugin-row__summary,
.plugin-row--grid .plugin-row__summary {
  align-items: center;
  min-height: 0;
  gap: 12px;
}

.plugin-row--flat .plugin-row__main,
.plugin-row--grid .plugin-row__main {
  align-items: flex-start;
  gap: 12px;
  padding: 12px 0;
}

.plugin-row--grid .plugin-row__main {
  padding: 14px 0;
}

.plugin-row--flat .plugin-row__text,
.plugin-row--grid .plugin-row__text {
  gap: 2px;
}

.plugin-row--flat :deep(.plugin-actions) {
  padding: 12px 0 12px 12px;
}

.plugin-row--grid :deep(.plugin-actions) {
  padding: 14px 0 14px var(--space-2);
}
</style>
