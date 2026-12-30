<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { isImeKeyEvent } from '../../ui';

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu;

const props = defineProps<{
  modelValue: string;
  label: string;
  maxlength?: number;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  submit: [];
  cancel: [];
  blur: [];
}>();

const el = ref<HTMLElement | null>(null);
let composing = false;

function clean(value: string): string {
  return value.replaceAll(CONTROL_CHARS, '');
}

function selectionOffsets(node: HTMLElement): [number, number] {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return [0, 0];
  const range = selection.getRangeAt(0);
  if (!node.contains(range.commonAncestorContainer)) return [0, 0];
  const before = range.cloneRange();
  before.selectNodeContents(node);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return [start, start + range.toString().length];
}

function setCaretOffset(node: HTMLElement, offset: number): void {
  const selection = window.getSelection();
  if (!selection) return;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let current = walker.nextNode();
  while (current) {
    const length = current.textContent?.length ?? 0;
    if (remaining <= length) {
      selection.collapse(current, remaining);
      return;
    }
    remaining -= length;
    current = walker.nextNode();
  }
  selection.collapse(node, node.childNodes.length);
}

function normalizeDom(limit?: number): string {
  const node = el.value;
  if (!node) return '';
  let text = clean(node.textContent ?? '');
  if (limit !== undefined) text = text.slice(0, limit);
  if (node.childNodes.length !== 1 || node.firstChild?.nodeType !== Node.TEXT_NODE || node.textContent !== text) {
    const [start] = selectionOffsets(node);
    node.textContent = text;
    setCaretOffset(node, Math.min(start, text.length));
  }
  return text;
}

function insertPlain(raw: string, at?: Range | null): void {
  const node = el.value;
  if (!node) return;
  let text = clean(raw);
  if (props.maxlength !== undefined) {
    const current = clean(node.textContent ?? '');
    const [start, end] = at ? [0, 0] : selectionOffsets(node);
    const remaining = Math.max(0, props.maxlength - (current.length - (end - start)));
    text = text.slice(0, remaining);
  }
  if (document.activeElement !== node) node.focus();
  const selection = window.getSelection();
  if (at && selection) {
    selection.removeAllRanges();
    selection.addRange(at);
  }
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;
  if (selection && selection.rangeCount > 0 && node.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const inserted = document.createTextNode(text);
    range.insertNode(inserted);
    selection.collapse(inserted, text.length);
  } else {
    node.textContent = (node.textContent ?? '') + text;
  }
  emit('update:modelValue', normalizeDom(props.maxlength));
}

function onKeydown(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    emit('submit');
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('cancel');
  }
}

function onBeforeInput(event: InputEvent): void {
  if (
    event.inputType === 'insertParagraph' ||
    event.inputType === 'insertLineBreak' ||
    event.inputType.startsWith('format')
  ) {
    event.preventDefault();
    return;
  }
  if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop' || event.inputType === 'insertFromPasteAsQuotation') {
    event.preventDefault();
    insertPlain(event.dataTransfer?.getData('text/plain') ?? '');
    return;
  }
  if (!composing && !event.isComposing && event.inputType === 'insertText' && event.data) {
    const text = clean(event.data);
    const current = clean(el.value?.textContent ?? '');
    const [start, end] = el.value ? selectionOffsets(el.value) : [0, 0];
    const remaining = props.maxlength === undefined ? text.length : Math.max(0, props.maxlength - (current.length - (end - start)));
    if (text !== event.data || text.length > remaining) {
      event.preventDefault();
      insertPlain(text.slice(0, remaining));
    }
  }
}

function onPaste(event: ClipboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
  insertPlain(event.clipboardData?.getData('text/plain') ?? '');
}

function onDrop(event: DragEvent): void {
  event.preventDefault();
  event.stopPropagation();
  const text = event.dataTransfer?.getData('text/plain') ?? '';
  const at = document.caretRangeFromPoint?.(event.clientX, event.clientY) ?? null;
  insertPlain(text, at);
}

function onInput(): void {
  if (!el.value) return;
  emit('update:modelValue', composing ? clean(el.value.textContent ?? '') : normalizeDom(props.maxlength));
}

function onCompositionStart(): void {
  composing = true;
}

function onCompositionEnd(): void {
  composing = false;
  emit('update:modelValue', normalizeDom(props.maxlength));
}

function focus(): void {
  el.value?.focus();
}

function select(): void {
  const node = el.value;
  const selection = window.getSelection();
  if (!node || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

onMounted(() => {
  if (el.value) el.value.textContent = clean(props.modelValue);
});

watch(() => props.modelValue, (value) => {
  const node = el.value;
  if (!node || composing) return;
  const next = clean(value);
  if ((node.textContent ?? '') !== next) node.textContent = next;
});

defineExpose({ focus, select, el });
</script>

<template>
  <div
    ref="el"
    class="inline-rename"
    contenteditable="plaintext-only"
    role="textbox"
    aria-multiline="false"
    :aria-label="label"
    spellcheck="false"
    autocapitalize="off"
    autocomplete="off"
    autocorrect="off"
    @keydown="onKeydown"
    @beforeinput="onBeforeInput"
    @input="onInput"
    @paste="onPaste"
    @drop="onDrop"
    @compositionstart="onCompositionStart"
    @compositionend="onCompositionEnd"
    @blur="emit('blur')"
  />
</template>

<style scoped>
.inline-rename {
  box-sizing: border-box;
  flex: 0 1 auto;
  width: max-content;
  min-width: 0;
  max-width: 100%;
  height: 26px;
  padding: 0 6px;
  overflow-x: auto;
  overflow-y: hidden;
  border: var(--p-hairline) solid var(--color-accent);
  border-radius: var(--radius-xs);
  outline: 0;
  background: var(--color-bg);
  box-shadow: 0 0 0 3px var(--color-accent-soft);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 24px;
  white-space: nowrap;
  scrollbar-width: none;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
  -webkit-app-region: no-drag;
}
.inline-rename::-webkit-scrollbar {
  display: none;
}
</style>
