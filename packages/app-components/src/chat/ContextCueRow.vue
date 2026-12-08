<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, SegmentedControl } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import { DebugContextEnsureDetailKey } from '@moonshot-ai/app-client/composables';
import { formatTokenEstimate, type DebugContextCue } from '@moonshot-ai/app-core/lib';
import { useHistoryState } from './historyState';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = defineProps<{
  cue: DebugContextCue;
}>();

const { t } = useI18n();
const ensureDetail = inject(DebugContextEnsureDetailKey, undefined);

const open = useHistoryState(`debug-cue:${props.cue.id}`, false);
const activePane = ref<'primary' | 'extra'>('primary');

const hasExtra = computed(
  () => Boolean(props.cue.extraContent && props.cue.extraContent !== props.cue.content),
);

const paneOptions = computed(() => [
  { value: 'primary', label: t('inspector.debug.tabNote') },
  { value: 'extra', label: t('inspector.debug.tabProjected') },
]);

const canExpand = computed(
  () => Boolean(props.cue.content.trim().length > 0 || props.cue.loading),
);

const iconName = computed<IconName>(() => {
  switch (props.cue.kind) {
    case 'system-reminder':
      return 'bell';
    case 'dynamic-tool-schema':
      return 'mcp';
    case 'skill':
      return 'bolt';
    case 'hook':
      return 'plugin';
    case 'trigger':
      if (props.cue.label === 'cron-fire') return 'clock';
      if (props.cue.label === 'goal_continuation') return 'target';
      return 'refresh';
    case 'attachment-context':
      return 'attachment';
    case 'compaction-prompt':
      return 'collapse';
    case 'tool-note':
      return 'message';
  }
});

const titleLabel = computed(() => {
  if (props.cue.label === 'plugin-command') {
    return t('inspector.debug.cueLabel.plugin-command');
  }
  return t(`inspector.debug.cueLabel.${props.cue.kind}`);
});

const tokenText = computed(() =>
  props.cue.tokens !== undefined && props.cue.tokens > 0
    ? formatTokenEstimate(props.cue.tokens)
    : '',
);

const panelTitle = computed(() => {
  const parts = [titleLabel.value];
  if (props.cue.badge) parts.push(props.cue.badge);
  return parts.join(' · ');
});

const activeText = computed(() => {
  if (hasExtra.value && activePane.value === 'extra') {
    return props.cue.extraContent ?? props.cue.content;
  }
  return props.cue.content;
});

function selectPane(value: string): void {
  activePane.value = value === 'extra' ? 'extra' : 'primary';
}

function toggle(): void {
  if (!canExpand.value) return;
  const next = !open.value;
  open.value = next;
  if (next && props.cue.itemId) {
    ensureDetail?.(props.cue.itemId);
  }
}
</script>

<template>
  <ToolDisclosure
    class="debug-cue-row"
    :data-cue-kind="cue.kind"
    status="ok"
    :open="open"
    :expandable="canExpand"
    @toggle="toggle"
  >
    <template #leading>
      <Icon :name="iconName" size="sm" />
    </template>
    <span class="tl-name">{{ titleLabel }}</span>
    <Badge v-if="cue.badge" size="sm" variant="neutral">{{ cue.badge }}</Badge>
    <span v-if="cue.preview" class="tl-dim">{{ cue.preview }}</span>
    <template #trailing>
      <span v-if="tokenText" class="tl-chip">{{ tokenText }}</span>
    </template>
    <template #body>
      <ToolPanel
        :title="panelTitle"
        :meta="tokenText"
        :copy-text="activeText"
        scroll
        compact
      >
        <template v-if="hasExtra" #actions>
          <SegmentedControl
            :model-value="activePane"
            :options="paneOptions"
            size="xs"
            @click.stop
            @update:model-value="selectPane"
          />
        </template>
        <div v-if="cue.loading && !activeText" class="ccr-loading">
          {{ t('inspector.debug.loadingDetail') }}
        </div>
        <pre v-else class="tp-pre">{{ activeText }}</pre>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.ccr-loading {
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
}
</style>
