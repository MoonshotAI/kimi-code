<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button } from '@moonshot-ai/app-ui';

defineProps<{ theirs: string }>();
const emit = defineEmits<{ theirs: []; mine: [] }>();
const { t } = useI18n();
</script>

<template>
  <div class="conflict" role="alert">
    <p class="conflict-title">{{ t('projectDetails.conflict.title') }}</p>
    <div class="conflict-text" :class="{ 'is-empty': !theirs }" tabindex="0">
      {{ theirs || t('projectDetails.conflict.empty') }}
    </div>
    <div class="conflict-foot">
      <Button type="button" size="xs" variant="secondary" @click="emit('theirs')">
        {{ t('projectDetails.conflict.useTheirs') }}
      </Button>
      <Button type="button" size="xs" variant="secondary" @click="emit('mine')">
        {{ t('projectDetails.conflict.keepMine') }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.conflict {
  margin-top: 8px;
  padding: 8px 10px;
  border: var(--p-hairline) solid var(--color-warning-bd);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
  line-height: 20px;
}
.conflict-title { margin: 0; color: var(--color-warning); }
.conflict-text { max-height: 160px; margin: 4px 0 8px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.conflict-text.is-empty { color: var(--color-text-muted); }
.conflict-text:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
.conflict-foot { display: flex; justify-content: flex-end; gap: 8px; }
</style>
