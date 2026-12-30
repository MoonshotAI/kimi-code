<script setup lang="ts">
import { computed } from 'vue';
import { Badge } from '../ui';
import { useKimiI18n } from '../i18n';
import { frontmatterMetadata } from './lib/frontmatterMetadata';

const props = defineProps<{ source: string }>();
const { t } = useKimiI18n();
const entries = computed(() => frontmatterMetadata(props.source));
</script>

<template>
  <div class="md-frontmatter" role="region" :aria-label="t('filePreview.metadata')">
    <dl v-if="entries" class="metadata-fields">
      <template v-for="entry in entries" :key="entry.key">
        <dt>{{ entry.key }}</dt>
        <dd>
          <div v-if="entry.tags" class="metadata-tags">
            <span v-for="(tag, index) in entry.tags" :key="index" class="metadata-tag">
              <Badge size="lg">{{ tag }}</Badge>
            </span>
          </div>
          <span v-else class="metadata-value">{{ entry.value }}</span>
        </dd>
      </template>
    </dl>
    <pre v-else class="metadata-source">{{ source }}</pre>
  </div>
</template>

<style scoped>
.md-frontmatter {
  padding-bottom: var(--space-3);
  border-bottom: var(--p-hairline) solid var(--markdown-border-color);
  font: var(--md-b3)/var(--leading-normal) var(--font-ui);
}
.metadata-fields {
  display: grid;
  grid-template-columns: fit-content(40%) minmax(0, 1fr);
  gap: 2px var(--space-4);
  margin: 0;
}
.metadata-fields dt {
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
}
.metadata-fields dd {
  min-width: 0;
  margin: 0;
  color: var(--color-text-muted);
}
.metadata-value {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.metadata-tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}
.metadata-tag {
  max-width: 100%;
  overflow-x: auto;
}
.metadata-tag .ui-badge {
  background: var(--color-selected);
  color: var(--color-text);
  border-color: transparent;
}
.metadata-source {
  margin: 0;
  color: var(--color-text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  font-family: var(--font-mono);
}
</style>
