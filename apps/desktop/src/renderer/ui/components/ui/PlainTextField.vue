<script lang="ts">
const LINE_BLOCKS = new Set(['DIV', 'P']);

function plaintextOnly(): boolean {
  const probe = document.createElement('div');
  probe.setAttribute('contenteditable', 'plaintext-only');
  return probe.contentEditable === 'plaintext-only';
}

function lines(value: string): string {
  return value.replaceAll(/\r\n?/g, '\n');
}

/** A line break at the end of a block only holds its last line open; it is not part of the text. */
function textOf(block: Node): string {
  let text = '';
  let last: 'none' | 'line' | 'block' = 'none';
  for (const node of block.childNodes) {
    const isBlock = LINE_BLOCKS.has(node.nodeName);
    const part = isBlock ? textOf(node) : node.nodeName === 'BR' ? '\n' : (node.textContent ?? '');
    if (!isBlock && part === '') continue;
    if (last === 'block' || (isBlock && last === 'line' && !text.endsWith('\n'))) text += '\n';
    text += part;
    last = isBlock ? 'block' : 'line';
  }
  return last === 'line' ? text.replace(/\n$/, '') : text;
}
</script>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';

// A field for several lines of plain text that is always as tall as its text.
// The browser owns the content while the user types: it is written only when it
// opens and when the value changes from outside, so the caret never jumps.
const props = defineProps<{ modelValue: string; placeholder?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const el = ref<HTMLElement | null>(null);
const rich = !plaintextOnly();

function read(): string {
  return el.value === null ? '' : lines(textOf(el.value));
}

function write(value: string): void {
  if (el.value === null) return;
  const text = lines(value);
  el.value.textContent = text.endsWith('\n') ? `${text}\n` : text;
  if (document.activeElement === el.value) caretToEnd();
}

function caretToEnd(): void {
  const node = el.value?.firstChild;
  if (node) getSelection()?.collapse(node, lines(props.modelValue).length);
}

function focus(): void {
  el.value?.focus();
  caretToEnd();
}

onMounted(() => write(props.modelValue));
watch(() => props.modelValue, (value) => {
  if (lines(value) !== read()) write(value);
}, { flush: 'post' });

function insert(text: string): void {
  // The only way to insert text that undo still knows.
  document.execCommand('insertText', false, lines(text));
}

// Without `plaintext-only`, line breaks, pastes, drops and formatting are kept plain by hand.
function onPaste(event: ClipboardEvent): void {
  if (!rich) return;
  event.preventDefault();
  insert(event.clipboardData?.getData('text/plain') ?? '');
}

function onBeforeInput(event: InputEvent): void {
  if (!rich) return;
  if (event.inputType === 'insertParagraph') {
    event.preventDefault();
    document.execCommand('insertLineBreak');
  } else if (event.inputType === 'insertFromDrop') {
    event.preventDefault();
    const at = event.getTargetRanges()[0];
    if (at) getSelection()?.setBaseAndExtent(at.startContainer, at.startOffset, at.endContainer, at.endOffset);
    insert(event.dataTransfer?.getData('text/plain') ?? '');
  } else if (event.inputType.startsWith('format')) event.preventDefault();
}

/** The app takes every drop on the page as an attachment; text dropped here belongs to the field. */
function onDrop(event: DragEvent): void {
  const types = event.dataTransfer?.types ?? [];
  if (types.includes('text/plain') && !types.includes('Files')) event.stopPropagation();
}

defineExpose({ el, focus });
</script>

<template>
  <div
    ref="el"
    class="ui-plain-text"
    :class="{ 'is-empty': modelValue === '' }"
    :contenteditable="rich ? 'true' : 'plaintext-only'"
    role="textbox"
    aria-multiline="true"
    :aria-placeholder="placeholder"
    :data-placeholder="placeholder"
    @input="emit('update:modelValue', read())"
    @paste="onPaste"
    @drop="onDrop"
    @beforeinput="onBeforeInput($event as InputEvent)"
  />
</template>

<style scoped>
.ui-plain-text {
  --field-pad-y: 7px;
  --field-pad-x: 10px;
  position: relative;
  box-sizing: content-box;
  min-height: 3lh;
  padding: var(--field-pad-y) var(--field-pad-x);
  overflow: clip;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-overlay);
  box-shadow: var(--shadow-xs);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
  transition: border-color var(--duration-base) var(--ease-out), box-shadow var(--duration-base) var(--ease-out);
}
.ui-plain-text.is-empty::before {
  content: attr(data-placeholder);
  position: absolute;
  inset: var(--field-pad-y) var(--field-pad-x) auto;
  color: var(--color-text-faint);
  pointer-events: none;
}
.ui-plain-text:focus { outline: none; border-color: var(--color-accent); box-shadow: var(--p-focus-ring); }
</style>
