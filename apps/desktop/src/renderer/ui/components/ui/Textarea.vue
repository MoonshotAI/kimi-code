<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useAttrs, watch } from 'vue';
import { useFormFieldControl } from './formFieldContext';

export type TextareaAutosize = boolean | { minRows?: number; maxRows?: number };

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  modelValue?: string;
  rows?: number;
  autosize?: TextareaAutosize;
  size?: 'sm' | 'md';
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  error?: boolean;
  resize?: boolean;
  id?: string;
}>(), {
  rows: 3,
  autosize: false,
  size: 'md',
  resize: true,
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  input: [value: string];
  change: [value: string];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
  keydown: [event: KeyboardEvent];
}>();

const attrs = useAttrs();
const { field, invalid, describedBy } = useFormFieldControl(() => props.error);
const textareaRef = ref<HTMLTextAreaElement | null>(null);

const autosizeEnabled = computed(() => props.autosize !== false);
const minRows = computed(() => (typeof props.autosize === 'object' ? props.autosize.minRows : undefined) ?? props.rows);
const maxRows = computed(() => (typeof props.autosize === 'object' ? props.autosize.maxRows : undefined));

function rowHeight(el: HTMLTextAreaElement): { line: number; chrome: number } {
  const style = getComputedStyle(el);
  const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
  const chrome =
    Number.parseFloat(style.paddingTop)
    + Number.parseFloat(style.paddingBottom)
    + Number.parseFloat(style.borderTopWidth)
    + Number.parseFloat(style.borderBottomWidth);
  return { line, chrome };
}

function resizeToContent(): void {
  const el = textareaRef.value;
  if (!autosizeEnabled.value || !el) return;
  const { line, chrome } = rowHeight(el);
  const min = minRows.value * line + chrome;
  const max = maxRows.value === undefined ? Number.POSITIVE_INFINITY : maxRows.value * line + chrome;
  el.style.height = 'auto';
  const content = el.scrollHeight + el.offsetHeight - el.clientHeight;
  const next = Math.min(Math.max(content, min), max);
  el.style.height = `${next}px`;
  el.style.overflowY = content > max ? 'auto' : 'hidden';
}

function onInput(event: Event): void {
  const value = (event.target as HTMLTextAreaElement).value;
  emit('update:modelValue', value);
  emit('input', value);
  if (autosizeEnabled.value) resizeToContent();
}

function onChange(event: Event): void {
  emit('change', (event.target as HTMLTextAreaElement).value);
}

let observer: ResizeObserver | undefined;
let previousWidth = 0;
watch(() => [props.modelValue, props.autosize, props.rows], () => void nextTick(resizeToContent));
onMounted(() => {
  if (!textareaRef.value) return;
  observer = new ResizeObserver((entries) => {
    const width = entries[0]?.contentRect.width ?? 0;
    if (width !== previousWidth) {
      previousWidth = width;
      resizeToContent();
    }
  });
  observer.observe(textareaRef.value);
  void document.fonts?.ready.then(resizeToContent);
  resizeToContent();
});
onUnmounted(() => observer?.disconnect());

function focus(): void {
  textareaRef.value?.focus();
}
function select(): void {
  textareaRef.value?.select();
}
defineExpose({ el: textareaRef, focus, select });
</script>

<template>
  <textarea
    v-bind="attrs"
    :id="id ?? field?.controlId"
    ref="textareaRef"
    class="ui-textarea"
    :class="[{ 'has-error': invalid, 'no-resize': !resize || autosizeEnabled, 'is-autosize': autosizeEnabled }, `ui-textarea--${size}`]"
    :value="modelValue"
    :rows="rows"
    :placeholder="placeholder"
    :disabled="disabled"
    :readonly="readonly"
    :aria-invalid="invalid ? 'true' : undefined"
    :aria-describedby="describedBy"
    @input="onInput"
    @change="onChange"
    @focus="emit('focus', $event)"
    @blur="emit('blur', $event)"
    @keydown="emit('keydown', $event)"
  />
</template>

<style scoped>
.ui-textarea {
  width: 100%;
  min-height: 84px;
  resize: vertical;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-overlay);
  box-shadow: var(--shadow-xs);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  padding: 10px 12px;
  transition: border-color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}
.ui-textarea--sm { min-height: 4rem; padding: var(--space-2); font-size: var(--text-sm); }
.ui-textarea::placeholder { color: var(--color-text-faint); }
.ui-textarea.is-autosize { overflow: hidden; }
.ui-textarea.no-resize { resize: none; }
.ui-textarea:hover:not(:disabled):not(:focus) { border-color: var(--color-line-strong); }
.ui-textarea:focus { outline: none; border-color: var(--color-accent); box-shadow: var(--p-focus-ring); }
.ui-textarea:disabled { opacity: 0.5; cursor: not-allowed; }
.ui-textarea[readonly] { background: var(--color-surface-sunken); }
.ui-textarea.has-error { border-color: var(--color-danger); }
.ui-textarea.has-error:focus { box-shadow: 0 0 0 3px var(--color-danger-soft); }
</style>
