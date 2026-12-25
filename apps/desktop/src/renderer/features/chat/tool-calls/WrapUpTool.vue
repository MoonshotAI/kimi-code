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
const open = computed(() => asked.value !== undefined && choices?.openId.value === props.tool.id);
const recap = computed(() => (props.question === 'alone' ? undefined : str(args.value.recap)));
const text = computed(() => {
  if (open.value) return asked.value!.ask;
  return [recap.value, asked.value?.ask ?? str(args.value.ask)].filter(Boolean).join('\n\n');
});
</script>

<template>
  <div class="wrap-up" :class="{ 'is-question': asked, 'is-open': open }">
    <Markdown v-if="open && recap" :text="recap" />
    <div :class="{ 'wrap-up-box': open }">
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
  </div>
</template>

<style scoped>
.wrap-up { color: var(--color-text); font-size: var(--text-base); line-height: var(--leading-prose); }
.wrap-up :deep(p) { margin: 0; }
.wrap-up :deep(p + p) { margin-top: 8px; }
.wrap-up-box {
  --markdown-block-space-before: 0px;
  --markdown-font-weight-regular: var(--weight-medium);
  margin-bottom: 6px;
  padding: 12px 14px 14px;
  border: max(var(--p-hairline), 1px) solid var(--color-accent-bd);
  border-radius: var(--radius-lg);
  background: var(--color-accent-soft);
  overflow-wrap: anywhere;
}
.wrap-up > * + .wrap-up-box { margin-top: 12px; }
.wrap-up-options { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.wrap-up-options .wrap-up-option { height: auto; min-height: 32px; max-width: 100%; padding-block: 5px; background-color: var(--color-surface-raised); white-space: normal; text-align: start; overflow-wrap: anywhere; }
.wrap-up-options .wrap-up-option:not(:disabled):hover { background-color: var(--color-surface-raised); background-image: linear-gradient(var(--color-fill-1), var(--color-fill-1)); }
/* The usual focus ring has the colour of the box, so it would not show here. */
.wrap-up-options .wrap-up-option:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; box-shadow: none; }
.wrap-up-option :deep(.ui-button__content) { min-width: 0; }
@media (pointer: coarse), (max-width: 640px) {
  .wrap-up-options .wrap-up-option { min-height: 44px; padding-block: 11px; }
}
</style>
