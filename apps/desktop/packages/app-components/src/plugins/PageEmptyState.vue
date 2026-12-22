<script setup lang="ts">
import { Button, Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';

defineProps<{
  icon: IconName;
  title: string;
  hint: string;
  actionLabel: string;
}>();

const emit = defineEmits<{ action: [] }>();
</script>

<template>
  <div class="ext-page-empty">
    <Icon :name="icon" size="lg" class="ext-page-empty__icon" />
    <p class="ext-page-empty__title">{{ title }}</p>
    <p class="ext-page-empty__hint">{{ hint }}</p>
    <Button variant="secondary" @click="emit('action')">
      {{ actionLabel }}
    </Button>
  </div>
</template>

<style scoped>
.ext-page-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120px 16px 64px;
  text-align: center;
}

.ext-page-empty__icon {
  width: 24px;
  height: 24px;
  margin-bottom: 16px;
  color: var(--color-text-faint);
}

.ext-page-empty__title {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
}

.ext-page-empty__hint {
  margin: 6px 0 20px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
