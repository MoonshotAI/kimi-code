<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon } from '@moonshot-ai/app-ui';
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginActions from './PluginActions.vue';
import PluginIcon from './PluginIcon.vue';
import PluginStatus from './PluginStatus.vue';

const props = defineProps<{
  row: PluginViewModel;
  meta?: string;
  statusText?: string;
  statusTone?: 'warning' | 'danger';
  actionLabel?: string;
  actionTone?: 'warning' | 'danger';
  actionBusy?: boolean;
  flat?: boolean;
  grid?: boolean;
  dimmed?: boolean;
}>();
const emit = defineEmits<{
  details: [];
  installed: [row: PluginViewModel];
  action: [];
}>();
const { t } = useI18n();

const version = computed(() =>
  props.row.installedPlugin?.version ?? props.row.catalogEntry?.version ?? props.row.capability?.version,
);
const description = computed(() =>
  props.row.shortDescription && props.row.shortDescription !== '-' ? props.row.shortDescription : '',
);
</script>

<template>
  <article class="plugin-row" :class="{ 'plugin-row--flat': flat, 'plugin-row--grid': grid, 'plugin-row--dimmed': dimmed }">
    <div class="plugin-row__body">
      <div class="plugin-row__summary">
        <button
          type="button"
          class="plugin-row__main"
          :data-plugin-row="row.id"
          @click="emit('details')"
        >
          <PluginIcon :src="row.iconUrl" />
          <span class="plugin-row__text">
            <span class="plugin-row__title">
              <span class="plugin-row__name">{{ row.displayName }}</span>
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
              <Icon name="alert-triangle" size="sm" />
              <span class="plugin-row__ellipsis">{{ statusText }}</span>
            </span>
            <span
              v-else-if="description"
              class="plugin-row__description"
            >
              {{ description }}
            </span>
            <span v-if="meta && !statusText" class="plugin-row__meta">{{ meta }}</span>
          </span>
        </button>
        <div v-if="actionLabel || $slots.actions" class="plugin-row__trailing" @click.stop>
          <slot name="actions" />
          <Button
            v-if="actionLabel"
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
  display: -webkit-box;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.plugin-row__ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-row__meta {
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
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

.plugin-row__trailing {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  align-self: center;
}

.plugin-row--flat .plugin-row__summary,
.plugin-row--grid .plugin-row__summary {
  position: relative;
  align-items: center;
  min-height: 0;
  gap: 12px;
}

.plugin-row--flat .plugin-row__summary::before,
.plugin-row--grid .plugin-row__summary::before {
  content: '';
  position: absolute;
  inset: 0 -8px;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-base) var(--ease-out);
}

.plugin-row--flat:hover .plugin-row__summary::before,
.plugin-row--grid:hover .plugin-row__summary::before {
  opacity: 1;
}

.plugin-row--flat .plugin-row__summary > *,
.plugin-row--grid .plugin-row__summary > * {
  position: relative;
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
  align-items: center;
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

.plugin-row--flat .plugin-row__description,
.plugin-row--grid .plugin-row__description {
  display: block;
  overflow: hidden;
  color: var(--color-text-muted);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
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
