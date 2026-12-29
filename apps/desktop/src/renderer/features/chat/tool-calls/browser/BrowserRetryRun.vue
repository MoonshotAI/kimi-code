<script setup lang="ts">
import { computed, inject, provide } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '../../../../ui';
import { HistoryStateKey } from '../../../../core/contracts';
import type { OpenMediaRequest } from '../../../../core/client/types';
import type { ActivityItem } from '../../../chatTurnRendering';
import { useHistoryState } from '../../historyState';
import HistoryRow from '../../HistoryRow.vue';
import ThinkingBlock from '../../ThinkingBlock.vue';
import ToolCall from '../../ToolCall.vue';
import type { BrowserRetryItem } from '../browserRetries';
import { RecoveredToolKey } from '../toolStatusContext';
import BrowserToolDisclosure from './BrowserToolDisclosure.vue';

const props = withDefaults(defineProps<{ item: BrowserRetryItem; mobile?: boolean }>(), { mobile: false });
const emit = defineEmits<{ openMedia: [payload: OpenMediaRequest]; detach: [toolCallId: string] }>();
const { t } = useI18n();
const historyState = inject(HistoryStateKey, undefined);
const calls = computed(() => props.item.attempts.filter((attempt) => attempt.kind === 'tool').length);
const open = useHistoryState(`tool:${props.item.tool.id}:retries-open`, false);
provide(RecoveredToolKey, () => true);

function attemptKey(attempt: ActivityItem): string {
  return attempt.kind === 'tool' ? `tool-${attempt.tool.id || attempt.sourceIndex}` : `thinking-${attempt.sourceIndex}`;
}

function attemptState(attempt: ActivityItem): Map<string, unknown> | undefined {
  if (historyState === undefined) return undefined;
  const key = `retry:${attemptKey(attempt)}`;
  const known = historyState.get(key);
  if (known instanceof Map) return known as Map<string, unknown>;
  const created = new Map<string, unknown>();
  historyState.set(key, created);
  return created;
}
</script>

<template>
  <BrowserToolDisclosure
    class="browser-retry"
    :tool="item.tool"
    status="ok"
    :open="open"
    @toggle="open = !open"
    @open-media="emit('openMedia', $event)"
  >
    <template #trailing>
      <span class="tl-pill brr-chip">
        <Icon name="refresh" size="sm" aria-hidden="true" />{{ t('tools.browser.retry.chip', { count: item.retries }) }}
      </span>
    </template>
    <template #body>
      <div v-if="open" class="brr-body">
        <div class="brr-caption">{{ t('tools.browser.retry.attempts', { count: calls }) }}</div>
        <template v-for="attempt in item.attempts" :key="attemptKey(attempt)">
          <component :is="attemptState(attempt) ? HistoryRow : 'div'" v-bind="attemptState(attempt) ? { state: attemptState(attempt) } : {}" class="brr-attempt">
            <ThinkingBlock
              v-if="attempt.kind === 'thinking'"
              :text="attempt.thinking"
              :mobile="mobile"
              :started-at="attempt.startedAt"
              :duration-ms="attempt.durationMs"
            />
            <ToolCall
              v-else
              :tool="attempt.tool"
              :mobile="mobile"
              @open-media="emit('openMedia', $event)"
              @detach="emit('detach', $event)"
            />
          </component>
        </template>
      </div>
    </template>
  </BrowserToolDisclosure>
</template>

<style scoped>
.brr-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  color: var(--color-text-faint);
  background: var(--color-fill-2);
}
.brr-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
}
.brr-caption {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}
.brr-attempt {
  min-width: 0;
}
</style>
