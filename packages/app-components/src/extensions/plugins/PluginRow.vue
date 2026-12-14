<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Spinner } from '@moonshot-ai/app-ui';
import { isMembershipCreditPlugin, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import ExtensionIcon from '../ExtensionIcon.vue';
import PluginActions from './PluginActions.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';
import '../extensionsRow.css';

const props = defineProps<{
  row: PluginViewModel;
  statusText?: string;
  statusTone?: 'warning' | 'danger' | 'muted';
  statusLoading?: boolean;
  authorized?: boolean;
  actionLabel?: string;
  actionTone?: 'warning';
  actionBusy?: boolean;
  authorizationUrl?: string;
  showCancel?: boolean;
  flat?: boolean;
  grid?: boolean;
  dimmed?: boolean;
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

function openAuthorizationUrl(): void {
  if (props.authorizationUrl !== undefined) window.open(props.authorizationUrl, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <article class="plugin-row" :class="{ 'plugin-row--flat': flat, 'plugin-row--grid': grid, 'plugin-row--dimmed': dimmed }">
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
              <span class="plugin-row__name">{{ row.displayName }}</span>
              <PluginMembershipBadge v-if="membershipPlugin" />
              <Badge
                v-if="row.installedPlugin?.managed"
                size="sm"
                variant="info"
                :title="t('settings.plugins.managedReadonly')"
              >
                {{ t('settings.plugins.managed') }}
              </Badge>
              <span v-if="version && !flat" class="plugin-row__version">{{ version }}</span>
            </span>
            <span
              v-if="statusText"
              class="plugin-row__status-line"
              :class="`plugin-row__status-line--${statusTone ?? 'warning'}`"
            >
              <Spinner v-if="statusLoading" size="sm" />
              <span class="plugin-row__ellipsis">{{ statusText }}</span>
            </span>
            <span
              v-else-if="description || authorized"
              class="plugin-row__description"
            >
              <span v-if="authorized" class="plugin-row__auth-badge">{{ t('settings.plugins.authorized') }}</span>
              <span v-if="description" class="plugin-row__ellipsis">{{ description }}</span>
            </span>
          </span>
        </button>
        <div v-if="actionLabel || authorizationUrl || showCancel || $slots.actions" class="plugin-row__trailing" @click.stop>
          <slot name="actions" />
          <Button
            v-if="authorizationUrl"
            size="xs"
            variant="secondary"
            @click="openAuthorizationUrl"
          >
            {{ t('settings.plugins.openAuthorizationLink') }}
          </Button>
          <Button
            v-if="showCancel"
            size="xs"
            variant="secondary"
            @click="emit('cancelAction')"
          >
            {{ t('settings.plugins.cancelAuthorization') }}
          </Button>
          <Button
            v-else-if="actionLabel"
            size="xs"
            variant="secondary"
            :class="{ 'plugin-row__action--warning': actionTone === 'warning' }"
            :loading="actionBusy"
            @click="emit('action')"
          >
            {{ actionLabel }}
          </Button>
        </div>
        <PluginActions
          :row="row"
          install-variant="secondary"
          @details="emit('details')"
          @installed="emit('installed', $event)"
        />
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

.plugin-row__main:focus-visible {
  outline: none;
  box-shadow: inset var(--p-focus-ring);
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
}

.plugin-row__version {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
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

.plugin-row__auth-badge {
  flex: none;
  padding: 0 4px;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  white-space: nowrap;
}

.plugin-row__ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-row__status-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-row__status-line :deep(svg) {
  flex: none;
}

.plugin-row__status-line--warning {
  color: var(--color-warning);
}

.plugin-row__status-line--danger {
  color: var(--color-danger);
}

.plugin-row__status-line--muted {
  color: var(--color-text-faint);
}

.plugin-row__status-line :deep(.ui-spinner) {
  color: var(--color-text-quaternary);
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

.plugin-row__trailing .plugin-row__action--warning {
  border-color: transparent;
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

.plugin-row__trailing .plugin-row__action--warning:not(:disabled):hover {
  background: var(--color-warning-soft);
  color: var(--color-warning);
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
  gap: 12px;
  padding: 12px 0 12px 12px;
}

.plugin-row--grid :deep(.plugin-actions) {
  gap: var(--space-2);
  padding: 14px 0 14px var(--space-2);
}

.plugin-row--dimmed .plugin-row__name {
  color: var(--color-text-faint);
}
</style>
