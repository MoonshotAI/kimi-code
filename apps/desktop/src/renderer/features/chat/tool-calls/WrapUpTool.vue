<script setup lang="ts">
import { computed, inject, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ToolCall } from '../../../core/client/types';
import { isApplePlatform } from '../../../core/lib';
import { Markdown } from '../../../markdown';
import { Button, Checkbox, isImeKeyEvent, Kbd, openDialogCount } from '../../../ui';
import { canChoose, choiceText, isTooLongToSend, takesRecommended, WrapUpChoicesKey, wrapUpQuestion } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';

const props = defineProps<{ tool: ToolCall; question?: 'alone' | 'after-recap' }>();

const { t } = useI18n();
const choices = inject(WrapUpChoicesKey, undefined);
const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const asked = computed(() => (props.question === undefined ? undefined : wrapUpQuestion(props.tool)));
const open = computed(() => asked.value !== undefined && choices?.openId.value === props.tool.id);
const recap = computed(() => (props.question === 'alone' ? undefined : str(args.value.recap)));
const text = computed(() => {
  if (open.value) return asked.value!.ask;
  return [recap.value, asked.value?.ask ?? str(args.value.ask)].filter(Boolean).join('\n\n');
});
const ticked = ref<readonly string[]>([]);
const chosen = computed(() => (asked.value?.items ?? []).filter((item) => ticked.value.includes(item)));

function tick(item: string, on: boolean): void {
  ticked.value = on ? [...ticked.value, item] : ticked.value.filter((one) => one !== item);
}

const root = ref<HTMLElement | null>(null);
const apple = isApplePlatform();
const recommended = computed(() => (open.value ? asked.value?.recommended : undefined));

/** Command+Enter takes the recommended answer the way a click does, while the card shows and the key would do nothing else. */
function takeRecommended(event: KeyboardEvent): void {
  const question = asked.value;
  const option = recommended.value;
  if (question === undefined || option === undefined || choices === undefined) return;
  if (openDialogCount.value > 0 || isImeKeyEvent(event) || root.value === null || root.value.getClientRects().length === 0) return;
  if (!takesRecommended(event, choices.keyFocus(event), apple)) return;
  if (choices.disabled.value || !canChoose(question, option, chosen.value)) return;
  event.preventDefault();
  choices.choose(question, option, chosen.value);
}

onMounted(() => document.addEventListener('keydown', takeRecommended, true));
onUnmounted(() => document.removeEventListener('keydown', takeRecommended, true));
onActivated(() => document.addEventListener('keydown', takeRecommended, true));
onDeactivated(() => document.removeEventListener('keydown', takeRecommended, true));
</script>

<template>
  <div ref="root" class="wrap-up" :class="{ 'is-question': asked, 'is-open': open }">
    <Markdown v-if="open && recap" :text="recap" />
    <div :class="{ 'wrap-up-box': open }">
      <Markdown :text="text" />
      <div v-if="open && asked?.items" class="wrap-up-items" role="group" :aria-label="asked.ask">
        <Checkbox
          v-for="item in asked.items"
          :key="item"
          class="wrap-up-item"
          :model-value="ticked.includes(item)"
          @update:model-value="tick(item, $event)"
        >{{ item }}</Checkbox>
      </div>
      <div v-if="open && asked" class="wrap-up-answers">
        <!-- Keeps the room of the longest texts, so that the list does not move while the user ticks. -->
        <div v-if="asked.items" class="wrap-up-options is-listed is-room" aria-hidden="true">
          <Button v-for="option in asked.options" :key="option" variant="outline" class="wrap-up-option" disabled>{{ choiceText(option, asked.items) }}<Kbd v-if="option === recommended" class="wrap-up-key" :keys="['mod', 'enter']" variant="button" /></Button>
        </div>
        <div class="wrap-up-options" :class="{ 'is-listed': asked.items }" role="group" :aria-label="asked.ask">
          <Button
            v-for="option in asked.options"
            :key="option"
            variant="outline"
            class="wrap-up-option"
            :disabled="choices?.disabled.value || !canChoose(asked, option, chosen)"
            :data-hint="isTooLongToSend(option, chosen) ? t('projects.question.tooLong') : undefined"
            :aria-description="isTooLongToSend(option, chosen) ? t('projects.question.tooLong') : undefined"
            :aria-keyshortcuts="option === recommended ? (apple ? 'Meta+Enter' : 'Control+Enter') : undefined"
            @click="choices?.choose(asked, option, chosen)"
          >{{ choiceText(option, chosen) }}<Kbd v-if="option === recommended" class="wrap-up-key" :keys="['mod', 'enter']" variant="button" /></Button>
        </div>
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
.wrap-up-items { display: flex; flex-direction: column; align-items: flex-start; margin-top: 6px; }
.wrap-up-item { max-width: 100%; min-height: 28px; }
.wrap-up-item :deep(.ui-check__label) { min-width: 0; overflow-wrap: anywhere; }
.wrap-up-answers { display: grid; margin-top: 10px; }
.wrap-up-answers > * { grid-area: 1 / 1; min-width: 0; }
.wrap-up-options { display: flex; flex-wrap: wrap; align-self: start; gap: 8px; }
.wrap-up-options.is-listed { flex-direction: column; flex-wrap: nowrap; align-items: flex-start; }
.wrap-up-options.is-room { visibility: hidden; }
.wrap-up-options .wrap-up-option { height: auto; min-height: 32px; max-width: 100%; padding-block: 5px; background-color: var(--color-surface-raised); white-space: normal; text-align: start; overflow-wrap: anywhere; }
.wrap-up-options .wrap-up-option:not(:disabled):hover { background-color: var(--color-surface-raised); background-image: linear-gradient(var(--color-fill-1), var(--color-fill-1)); }
/* The usual focus ring has the colour of the box, so it would not show here. */
.wrap-up-options .wrap-up-option:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; box-shadow: none; }
.wrap-up-option :deep(.ui-button__content) { min-width: 0; }
.wrap-up-key { margin-left: var(--space-1); }
@media (pointer: coarse), (max-width: 640px) {
  .wrap-up-item { width: 100%; min-height: 44px; }
  .wrap-up-options .wrap-up-option { min-height: 44px; padding-block: 11px; }
}
</style>
