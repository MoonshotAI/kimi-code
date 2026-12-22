<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge } from '@moonshot-ai/app-ui';
import { isMembershipCreditPlugin, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginActions from './PluginActions.vue';
import PluginIcon from './PluginIcon.vue';
import PluginMembershipBadge from './PluginMembershipBadge.vue';
import PluginStatus from './PluginStatus.vue';

const props = defineProps<{ row: PluginViewModel }>();
const emit = defineEmits<{ details: []; installed: [row: PluginViewModel] }>();
const { t } = useI18n();

const version = computed(() =>
  props.row.installedPlugin?.version ?? props.row.catalogEntry?.version ?? props.row.capability?.version,
);
const membershipPlugin = computed(() => isMembershipCreditPlugin(props.row));
</script>

<template>
  <article class="plugin-row">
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
              <PluginMembershipBadge v-if="membershipPlugin" />
              <Badge
                v-if="row.installedPlugin?.managed"
                size="sm"
                variant="info"
                :title="t('settings.plugins.managedReadonly')"
              >
                {{ t('settings.plugins.managed') }}
              </Badge>
              <span v-if="version" class="plugin-row__version">{{ version }}</span>
            </span>
            <span
              v-if="row.shortDescription && row.shortDescription !== '-'"
              class="plugin-row__description"
            >
              {{ row.shortDescription }}
            </span>
          </span>
        </button>
        <PluginActions :row="row" install-variant="secondary" @installed="emit('installed', $event)" />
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

.plugin-row__main:hover .plugin-row__name {
  color: var(--color-accent-hover);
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
  align-items: flex-start;
  gap: var(--space-2);
  min-width: 0;
  line-height: 1;
}

.plugin-row__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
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
</style>
