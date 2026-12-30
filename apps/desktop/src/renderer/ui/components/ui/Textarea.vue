<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useAttrs, watch } from 'vue';
import { useFormFieldControl } from './formFieldContext';

export type TextareaVariant = 'outlined' | 'filled' | 'borderless';
export type TextareaSize = 'sm' | 'md';
export type TextareaAutosize = boolean | { minRows?: number; maxRows?: number };

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  modelValue?: string;
  rows?: number;
  autosize?: TextareaAutosize;
  size?: TextareaSize;
  variant?: TextareaVariant;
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
  variant: 'outlined',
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
  el.style.overflowY = maxRows.value === undefined ? '' : content > max ? 'auto' : 'hidden';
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
watch(() => [props.modelValue, props.autosize, props.rows, props.size, props.variant], () => void nextTick(resizeToContent));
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
    :class="[
      `ui-textarea--${size}`,
      `ui-textarea--${variant}`,
      { 'has-error': invalid, 'no-resize': !resize || autosizeEnabled, 'is-autosize': autosizeEnabled },
    ]"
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
  display: block;
  width: 100%;
  min-height: 84px;
  resize: vertical;
  border-radius: var(--radius-md);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  padding: var(--space-3) var(--space-4);
  transition: border-color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}
.ui-textarea--sm {
  min-height: 64px;
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
  line-height: 18px;
}
.ui-textarea::placeholder { color: var(--color-text-faint); }
.ui-textarea.is-autosize { overflow: hidden; }
.ui-textarea.no-resize { resize: none; }
.ui-textarea:focus { outline: none; }

.ui-textarea--filled {
  border: 1px solid transparent;
  background: var(--color-hover);
}
.ui-textarea--outlined {
  border: var(--p-hairline) solid var(--color-line);
  background: transparent;
}
.ui-textarea--outlined:hover:not(:disabled):not(:focus):not(.has-error) { border-color: var(--color-line-strong); }
.ui-textarea--filled:focus,
.ui-textarea--outlined:focus { border-color: var(--color-accent); }
.ui-textarea--outlined:focus { box-shadow: inset 0 0 0 0.5px var(--color-accent); }
.ui-textarea--filled.has-error,
.ui-textarea--filled.has-error:focus,
.ui-textarea--outlined.has-error,
.ui-textarea--outlined.has-error:focus {
  border-color: var(--color-danger);
  box-shadow: none;
}
.ui-textarea--filled[readonly] { background: var(--color-fill-2); }
.ui-textarea--outlined[readonly] { background: var(--color-fill-1); }
.ui-textarea--borderless {
  padding-inline: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.ui-textarea:disabled {
  cursor: not-allowed;
  color: var(--color-text-muted);
}
.ui-textarea--filled:disabled,
.ui-textarea--outlined:disabled { background: var(--color-fill-1); }
</style>
