<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, isImeKeyEvent, Kbd } from '@moonshot-ai/app-ui';
import { resolveComposerBinding } from '@moonshot-ai/app-client/contracts';
import { isApplePlatform, isSelectAllKeyEvent } from '@moonshot-ai/app-core/lib';

const props = defineProps<{
  fileName: string;
  line: number;
  draft: string;
}>();

const emit = defineEmits<{
  updateDraft: [value: string];
  submit: [];
  cancel: [];
}>();

const { t } = useI18n();
const input = ref<HTMLTextAreaElement>();
const MAX_HEIGHT = 160;

function autosize(): void {
  const el = input.value;
  if (!el) return;
  el.style.height = 'auto';
  const capped = el.scrollHeight > MAX_HEIGHT;
  el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  el.style.overflowY = capped ? 'auto' : 'hidden';
}

onMounted(() => {
  input.value?.focus();
  autosize();
});
watch(() => props.draft, () => void nextTick(autosize));

function submit(): void {
  if (props.draft.trim().length === 0) {
    input.value?.focus();
    return;
  }
  emit('submit');
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('cancel');
    return;
  }
  if (isSelectAllKeyEvent(event)) {
    event.preventDefault();
    input.value?.select();
    return;
  }
  if (isImeKeyEvent(event)) return;
  const keyCtx = { expanded: false };
  const newlineBinding = resolveComposerBinding('newline', keyCtx);
  if (newlineBinding !== null && newlineBinding.matches(event)) {
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) return;
    event.preventDefault();
    document.execCommand('insertText', false, '\n');
    return;
  }
  const sendBinding = resolveComposerBinding('send', keyCtx);
  if (sendBinding !== null && sendBinding.matches(event)) {
    event.preventDefault();
    submit();
    return;
  }
  const swallowBinding = resolveComposerBinding('swallow', keyCtx);
  if (swallowBinding !== null && swallowBinding.matches(event)) {
    event.preventDefault();
  }
}

const enterHintKeys = computed<string[] | null>(() => {
  if (typeof KeyboardEvent === 'undefined') return ['enter'];
  const binding = resolveComposerBinding('send', { expanded: false });
  if (binding === null) return null;
  if (binding.matches(new KeyboardEvent('keydown', { key: 'Enter' }))) return ['enter'];
  const apple = isApplePlatform();
  const modProbe = new KeyboardEvent('keydown', { key: 'Enter', metaKey: apple, ctrlKey: !apple });
  return binding.matches(modProbe) ? ['mod', 'enter'] : null;
});
</script>

<template>
  <div class="ccb">
    <div class="ccb-head">{{ t('diff.commentOn') }} <b>{{ fileName }}:{{ line }}</b></div>
    <textarea
      ref="input"
      rows="2"
      :value="draft"
      :placeholder="t('diff.commentPlaceholder')"
      @input="emit('updateDraft', ($event.target as HTMLTextAreaElement).value)"
      @keydown="onKeydown"
    />
    <div class="ccb-actions">
      <Button variant="secondary" size="xs" @click="emit('cancel')">{{ t('diff.cancel') }}</Button>
      <Button variant="primary" size="xs" :disabled="draft.trim().length === 0" @click="submit">
        {{ t('diff.addComment') }}<Kbd v-if="enterHintKeys !== null" class="ccb-enter" :keys="enterHintKeys" variant="button" />
      </Button>
    </div>
  </div>
</template>

<style scoped>
.ccb {
  position: sticky;
  left: 12px;
  box-sizing: border-box;
  width: min(520px, calc(100cqw - 24px));
  margin: 6px 12px 10px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu);
  padding: var(--space-2) var(--space-3);
  font-family: var(--font-ui);
}
.ccb-head {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  margin-bottom: var(--space-1);
}
.ccb-head b {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.ccb textarea {
  display: block;
  width: 100%;
  min-height: 44px;
  border: none;
  outline: none;
  resize: none;
  overflow-y: hidden;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  padding: 0;
}
.ccb-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.ccb-enter {
  margin-left: var(--space-1);
}
</style>
