<script setup lang="ts">
import { computed, inject } from 'vue';
import type { ToolCall } from '../../../core/client/types';
import { Markdown } from '../../../markdown';
import { Button } from '../../../ui';
import { WrapUpChoicesKey, wrapUpQuestion } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';

const props = defineProps<{ tool: ToolCall; question?: 'alone' | 'after-recap' }>();

const choices = inject(WrapUpChoicesKey, undefined);
const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const asked = computed(() => (props.question === undefined ? undefined : wrapUpQuestion(props.tool)));
const text = computed(() => {
  const ask = asked.value?.ask ?? str(args.value.ask);
  return [props.question === 'alone' ? undefined : str(args.value.recap), ask].filter(Boolean).join('\n\n');
});
const open = computed(() => asked.value !== undefined && choices?.openId.value === props.tool.id);
</script>

<template>
  <div class="wrap-up" :class="{ 'is-question': asked }">
    <Markdown :text="text" />
    <div v-if="open && asked" class="wrap-up-options" role="group" :aria-label="asked.ask">
      <Button
        v-for="option in asked.options"
        :key="option"
        variant="outline"
        class="wrap-up-option"
        :disabled="choices?.disabled.value"
        @click="choices?.choose(asked, option)"
      >{{ option }}</Button>
    </div>
  </div>
</template>

<style scoped>
.wrap-up { color: var(--color-text); font-size: var(--text-base); line-height: var(--leading-prose); }
.wrap-up :deep(p) { margin: 0; }
.wrap-up :deep(p + p) { margin-top: 8px; }
.wrap-up-options { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.wrap-up-option { height: auto; min-height: 32px; max-width: 100%; padding-block: 5px; white-space: normal; text-align: start; overflow-wrap: anywhere; }
.wrap-up-option :deep(.ui-button__content) { min-width: 0; }
@media (pointer: coarse), (max-width: 640px) {
  .wrap-up-option { min-height: 44px; padding-block: 11px; }
}
</style>
