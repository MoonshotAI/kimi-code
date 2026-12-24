<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@moonshot-ai/app-ui';
import { errorText } from './format';

const props = defineProps<{
  dirty: boolean;
  conflict?: boolean;
  saving?: boolean;
  saved?: boolean;
  failure?: unknown;
}>();
const emit = defineEmits<{ save: [] }>();
const { t } = useI18n();

const status = computed(() => {
  if (props.failure) return errorText(props.failure, t);
  if (props.conflict) return t('projectSettings.changedElsewhere');
  if (props.dirty) return t('projectSettings.notSaved');
  return props.saved ? t('projectSettings.saved') : '';
});
</script>

<template>
  <div class="foot">
    <slot />
    <span class="status" :class="{ 'is-problem': failure, 'is-warning': conflict && !failure }" role="status">{{ status }}</span>
    <Button :disabled="!dirty" :loading="saving" @click="emit('save')">{{ t('projectSettings.save') }}</Button>
  </div>
</template>

<style scoped>
.foot { flex: none; display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-3); }
.status { flex: 1; font-size: var(--text-xs); line-height: 18px; text-align: right; color: var(--color-text-muted); }
.status.is-problem { color: var(--color-danger); }
.status.is-warning { color: var(--color-warning); }
</style>
