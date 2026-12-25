<script setup lang="ts">
import { nextTick, ref } from 'vue';
import Icon from './Icon.vue';

const props = defineProps<{
  modelValue: string;
  options: { value: string; label: string; description?: string }[];
  ariaLabel?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

defineSlots<{
  'description-addon'?: (props: { option: { value: string; label: string; description?: string } }) => unknown;
  detail?: (props: { option: { value: string; label: string; description?: string }; selected: boolean }) => unknown;
}>();

const root = ref<HTMLElement>();

function tabIndexOf(value: string, index: number): number {
  const hasSelection = props.options.some((option) => option.value === props.modelValue);
  if (hasSelection) return value === props.modelValue ? 0 : -1;
  return index === 0 ? 0 : -1;
}

function select(value: string): void {
  if (props.disabled || value === props.modelValue) return;
  emit('update:modelValue', value);
}

function onCardClick(event: MouseEvent, value: string): void {
  if (event.target instanceof Element && event.target.closest('.ui-radio-card__detail')) return;
  select(value);
}

function onKeydown(event: KeyboardEvent, index: number): void {
  const count = props.options.length;
  if (count === 0) return;
  let next: number;
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % count;
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + count) % count;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = count - 1;
  else return;
  event.preventDefault();
  const option = props.options[next];
  if (option === undefined) return;
  select(option.value);
  void nextTick(() => root.value?.querySelectorAll<HTMLElement>('.ui-radio-card__radio')[next]?.focus());
}
</script>

<template>
  <div ref="root" class="ui-radio-cards" :class="{ 'is-disabled': disabled }" role="radiogroup" :aria-label="ariaLabel">
    <div
      v-for="(option, index) in options"
      :key="option.value"
      class="ui-radio-card"
      :class="{ 'is-on': option.value === modelValue }"
      @click="onCardClick($event, option.value)"
    >
      <div class="ui-radio-card__main">
        <button
          class="ui-radio-card__radio"
          type="button"
          role="radio"
          :aria-checked="option.value === modelValue"
          :tabindex="tabIndexOf(option.value, index)"
          :disabled="disabled"
          @keydown="onKeydown($event, index)"
        >
          <span class="ui-radio-card__dot" aria-hidden="true">
            <Icon name="check" />
          </span>
          <span class="ui-radio-card__text">
            <span class="ui-radio-card__label">{{ option.label }}</span>
            <span v-if="option.description || $slots['description-addon']" class="ui-radio-card__desc-line">
              <span v-if="option.description" class="ui-radio-card__description">{{ option.description }}</span>
              <slot name="description-addon" :option="option" />
            </span>
          </span>
        </button>
      </div>
      <div
        v-if="$slots.detail && option.value === modelValue"
        class="ui-radio-card__detail"
      >
        <slot name="detail" :option="option" :selected="option.value === modelValue" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.ui-radio-cards {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
  border-radius: var(--radius-lg);
}
.ui-radio-cards.is-disabled { opacity: 0.5; }
.ui-radio-card {
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.ui-radio-card + .ui-radio-card {
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
}
.ui-radio-card:hover:not(.is-disabled) { background: var(--color-hover); }
.ui-radio-cards.is-disabled .ui-radio-card { cursor: not-allowed; }
.ui-radio-card.is-on { cursor: default; }
.ui-radio-card:has(.ui-radio-card__radio:focus-visible) {
  box-shadow: inset var(--p-focus-ring);
}
.ui-radio-card__main {
  position: relative;
}
.ui-radio-card__radio {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: var(--space-3) 14px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: inherit;
}
.ui-radio-card__radio:focus-visible { outline: none; }
.ui-radio-card__dot {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border: 1.2px solid var(--color-fill-4);
  border-radius: var(--radius-full);
  background: transparent;
  color: transparent;
  transition: background var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out);
}
.ui-radio-card__dot :deep(svg) { width: 11px; height: 11px; }
.ui-radio-card.is-on .ui-radio-card__dot {
  border-color: transparent;
  background: var(--color-accent);
  color: var(--color-text-on-accent);
}
.ui-radio-card__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ui-radio-card__label {
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  color: var(--color-text);
}
.ui-radio-card__desc-line {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}
.ui-radio-card__description {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.ui-radio-card__detail:empty { display: none; }
.ui-radio-card__detail {
  padding: var(--space-2) 14px var(--space-3) 40px;
  cursor: default;
}
</style>
