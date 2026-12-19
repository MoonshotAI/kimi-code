<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { OpenMediaRequest } from '@moonshot-ai/app-core/client/types';
import { computerUseArgFields, toolChip, toolGlyph } from '../../lib/toolMeta';
import MediaTool from './MediaTool.vue';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';
import OutputPanel from './OutputPanel.vue';
import { useToolCard, useToolCardExpansion, type ToolCardProps } from './useToolCard';

const props = withDefaults(defineProps<ToolCardProps>(), { mobile: false });
const emit = defineEmits<{ openMedia: [payload: OpenMediaRequest] }>();
const hasMedia = computed(() => props.tool.status === 'ok' && props.tool.media !== undefined);
const glyph = computed(() => toolGlyph(props.tool.name));
const { t } = useI18n();
const { status, label, summary, summaryFull, hasOutput } = useToolCard(props, t);
const argFields = computed(() => computerUseArgFields(t, props.tool.name, props.tool.arg));
const chip = computed(() =>
  toolChip(t, {
    name: props.tool.name,
    arg: props.tool.arg,
    output: props.tool.output,
    timing: props.tool.timing,
    status: props.tool.status,
  }),
);

const outputLines = computed(() => {
  if (!hasMedia.value) return props.tool.output;
  const text = props.tool.resultText?.trimEnd();
  return text ? text.split('\n') : undefined;
});
const emptyText = computed(() =>
  status.value === 'running' ? t('tools.output.waiting') : t('tools.output.empty'),
);
const canExpand = computed(
  () =>
    hasOutput.value ||
    hasMedia.value ||
    argFields.value.length > 0 ||
    (Boolean(summaryFull.value) && summaryFull.value !== summary.value),
);
const { open } = useToolCardExpansion(props, canExpand);
</script>

<template>
  <ToolDisclosure :status="status" :open="open" :expandable="canExpand" @toggle="open = !open">
    <template #leading><span class="gl" v-html="glyph" /></template>
    <span class="tl-name">{{ label }}</span>
    <span v-if="summary" class="tl-dim">{{ summary }}</span>
    <span v-if="chip" class="tl-faint">{{ chip }}</span>
    <template #status>
      <span v-if="status === 'error'" class="tl-status-err">· {{ t('tools.agent.status.error') }}</span>
    </template>
    <template #body>
      <ToolPanel scroll>
        <dl v-if="argFields.length > 0" class="gt-fields">
          <template v-for="field in argFields" :key="field.key">
            <dt>{{ field.label }}</dt>
            <dd>{{ field.value }}</dd>
          </template>
        </dl>
        <div v-if="summaryFull && summaryFull !== summary" class="gt-args">{{ summaryFull }}</div>
        <MediaTool
          v-if="hasMedia && open"
          class="gt-media"
          :tool="tool"
          :mobile="mobile"
          @open-media="emit('openMedia', $event)"
        />
        <OutputPanel
          v-if="outputLines || !hasMedia"
          :lines="outputLines"
          :empty-text="emptyText"
        />
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.gt-media {
  margin-bottom: var(--space-2);
}
.gt-args {
  margin: 0 0 var(--tool-panel-gap-block);
  color: var(--color-text-muted);
  font: var(--weight-regular) var(--tool-panel-font-size)/var(--tool-panel-line-height) var(--font-mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.gt-fields {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--tool-panel-gap-item) var(--tool-panel-padding-x);
  margin: 0 0 var(--tool-panel-gap-block);
  font: var(--weight-regular) var(--tool-panel-font-size)/var(--tool-panel-line-height) var(--font-mono);
}
.gt-fields dt {
  color: var(--color-text-faint);
  user-select: none;
}
.gt-fields dd {
  min-width: 0;
  margin: 0;
  color: var(--color-text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.gl {
  display: inline-flex;
  align-items: center;
}
</style>
