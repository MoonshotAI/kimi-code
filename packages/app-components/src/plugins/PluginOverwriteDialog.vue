<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { formatPluginOverwriteMeta, type PluginOverwriteComparison } from '@moonshot-ai/app-client/composables';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import ItemIcon from './ItemIcon.vue';

withDefaults(defineProps<{
  open: boolean;
  comparison?: PluginOverwriteComparison;
  busy?: boolean;
}>(), {
  comparison: undefined,
  busy: false,
});

const emit = defineEmits<{ confirm: []; cancel: [] }>();
const { t } = useI18n();
</script>

<template>
  <ConfirmDialog
    :open="open"
    :title="t('plugins.addPluginOverwriteTitle')"
    :message="t('plugins.addPluginOverwriteMessage')"
    :confirm-label="t('plugins.addPluginOverwriteAction')"
    :loading="busy"
    variant="danger"
    size="md"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(value) => { if (!value) emit('cancel'); }"
    @confirm="emit('confirm')"
    @cancel="emit('cancel')"
  >
    <div v-if="comparison" class="pp-overwrite">
      <div class="pp-overwrite__item">
        <span class="pp-overwrite__label">{{ t('plugins.addPluginOverwriteIncoming') }}</span>
        <div class="pp-overwrite__row">
          <ItemIcon :src="comparison.incoming.iconUrl" size="sm" />
          <span class="pp-overwrite__text">
            <span class="pp-overwrite__name">{{ comparison.incoming.name }}</span>
            <span class="pp-overwrite__meta">{{ formatPluginOverwriteMeta(comparison.incoming, t) }}</span>
          </span>
        </div>
      </div>
      <div class="pp-overwrite__item">
        <span class="pp-overwrite__label">{{ t('plugins.addPluginOverwriteExisting') }}</span>
        <div class="pp-overwrite__row">
          <ItemIcon :src="comparison.existing.iconUrl" size="sm" />
          <span class="pp-overwrite__text">
            <span class="pp-overwrite__name">{{ comparison.existing.name }}</span>
            <span class="pp-overwrite__meta">{{ formatPluginOverwriteMeta(comparison.existing, t) }}</span>
          </span>
        </div>
      </div>
    </div>
  </ConfirmDialog>
</template>

<style scoped>
.pp-overwrite {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
}

.pp-overwrite__item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.pp-overwrite__label {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pp-overwrite__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.pp-overwrite__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.pp-overwrite__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp-overwrite__meta {
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
