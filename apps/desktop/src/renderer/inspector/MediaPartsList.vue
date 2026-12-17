<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { SessionContextItemPart } from '@moonshot-ai/app-core/api';
import JsonTree from './JsonTree.vue';

defineProps<{
  parts: readonly SessionContextItemPart[];
  showHint: boolean;
}>();

const { t } = useI18n();
</script>

<template>
  <div v-if="parts.length > 0" class="media-parts-list">
    <div v-for="(part, idx) in parts" :key="idx" class="media-part-card">
      <div class="media-part-head">
        <span>{{ t('inspector.attachmentData') }}</span>
        <code v-if="part.name">{{ part.name }}</code>
        <span v-if="showHint" class="meta-faint">{{ t('inspector.mediaHint') }}</span>
      </div>
      <div class="tree-pad">
        <JsonTree :value="part.data" root />
      </div>
    </div>
  </div>
</template>

<style scoped>
.media-parts-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.media-part-card {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  background: var(--color-bg);
  overflow: hidden;
}

.media-part-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  background: var(--color-fill-1);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  font-size: 11px;
  color: var(--color-text-muted);
}

.meta-faint {
  color: var(--color-text-faint);
  font-size: 11px;
}

.tree-pad {
  padding: var(--space-3);
  user-select: text;
}
</style>
