<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { parseArgRecord, str } from './toolArgs';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });

const { t } = useI18n();

const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const recap = computed(() => str(args.value.recap) ?? '');
const ask = computed(() => str(args.value.ask) ?? '');
</script>

<template>
  <div class="wu-card" role="region" :aria-label="t('projects.tools.wrapUp')">
    <div class="wu-head">
      <Icon name="check" size="sm" class="wu-ic" aria-hidden="true" />
      <span class="wu-title">{{ t('projects.tools.wrapUp') }}</span>
    </div>
    <div v-if="recap" class="wu-recap">
      <Markdown :text="recap" />
    </div>
    <div v-if="ask" class="wu-ask">
      <Icon name="message" size="sm" class="wu-ask-ic" aria-hidden="true" />
      <span class="wu-ask-text">{{ ask }}</span>
    </div>
  </div>
</template>

<style scoped>
.wu-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: var(--space-2) 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
  font-family: var(--font-ui);
}
.wu-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.wu-ic {
  color: var(--color-success);
}
.wu-recap {
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
.wu-ask {
  display: inline-flex;
  align-items: flex-start;
  gap: var(--space-1-5);
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-md);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: var(--text-xs);
  line-height: 1.5;
}
.wu-ask-ic {
  flex: none;
  margin-top: 2px;
}
.wu-ask-text {
  color: var(--color-text);
}
</style>
