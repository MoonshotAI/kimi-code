<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';

defineProps<{ compact?: boolean }>();

const { t } = useI18n();
</script>

<template>
  <div class="files-drop" :class="{ 'is-compact': compact }">
    <span><Icon name="tower-add-file" size="sm" />{{ t('projectDetails.files.drop') }}</span>
  </div>
</template>

<style scoped>
.files-drop {
  position: absolute;
  z-index: calc(var(--z-raised) + 1);
  inset: 40px 8px 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px dashed var(--color-accent);
  border-radius: var(--radius-button);
  background: color-mix(in srgb, var(--color-bg) 94%, transparent);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  pointer-events: none;
}
.files-drop.is-compact { inset: 4px; }
.files-drop span { display: flex; align-items: center; gap: 6px; }
</style>
