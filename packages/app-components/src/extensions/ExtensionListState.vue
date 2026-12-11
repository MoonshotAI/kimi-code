<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button, Spinner } from '@moonshot-ai/app-ui';

withDefaults(defineProps<{
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
}>(), {
  loading: false,
  loaded: false,
  error: null,
});

const emit = defineEmits<{ retry: [] }>();
const { t } = useI18n();
</script>

<template>
  <div v-if="loading && !loaded" class="ext-state">
    <Spinner size="sm" />
    <span>{{ t('common.loading') }}</span>
  </div>
  <div v-else-if="error && !loaded" class="ext-state ext-state--error" role="alert">
    <span>{{ error }}</span>
    <Button size="sm" variant="secondary" @click="emit('retry')">
      {{ t('settings.plugins.retry') }}
    </Button>
  </div>
  <slot v-else />
</template>

<style scoped>
.ext-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: 64px 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.ext-state--error {
  flex-direction: column;
  color: var(--color-danger);
}
</style>
