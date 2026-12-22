<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, isImeKeyEvent, Kbd } from '@moonshot-ai/app-ui';
import { resolveComposerBinding } from '@moonshot-ai/app-client/contracts';
import { isSelectAllKeyEvent } from '@moonshot-ai/app-core/lib';
import { composerSendHintKeys } from '../lib/composerSendHint';
import { CommentSessionKey } from './commentSession';

const props = defineProps<{
  fileName: string;
  line: number;
  draft: string;
  deleted?: boolean;
  range?: string;
  lostCode?: string;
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

const session = inject(CommentSessionKey, null);
const sessionId = session?.id;


onMounted(() => {
  const caret = session?.caret;
  autosize();
  if (!caret) {
    input.value?.focus({ preventScroll: true });
  } else if (caret.focused) {
    input.value?.focus({ preventScroll: true });
    input.value?.setSelectionRange(caret.start, caret.end);
  }
});
onBeforeUnmount(() => {
  const el = input.value;
  if (!el || !session || session.id !== sessionId) return;
  session.caret = { focused: document.activeElement === el, start: el.selectionStart, end: el.selectionEnd };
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
  if (event.key === 'Escape' && !isImeKeyEvent(event)) {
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

const enterHintKeys = computed(composerSendHintKeys);
</script>

<template>
  <div class="ccb" :data-session="sessionId">
    <div class="ccb-card">
      <div class="ccb-head">{{ t('diff.commentOn') }} <template v-if="range"><b>{{ fileName }}</b> · {{ range }}</template><template v-else><b>{{ fileName }}:{{ line }}</b><template v-if="deleted"> ({{ t('diff.deletedLine') }})</template></template></div>
      <div v-if="lostCode !== undefined" class="ccb-lost" role="status">
        <span class="ccb-lost-note"><Icon name="alert-triangle" size="sm" />{{ t(range ? 'diff.commentLinesGone' : 'diff.commentLineGone') }}</span>
        <code v-if="lostCode.trim()" class="ccb-lost-code cp-text">{{ lostCode }}</code>
      </div>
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
  </div>
</template>

<style scoped>
.ccb {
  display: flow-root;
}
.ccb-card {
  position: sticky;
  left: 12px;
  box-sizing: border-box;
  width: min(520px, calc(100cqw - 24px));
  margin: 6px 12px 10px;
  border: 1px solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu);
  padding: var(--space-2);
  font-family: var(--font-ui);
}
.ccb-head,
.ccb-lost,
.ccb textarea {
  padding-inline: var(--space-1);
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
.ccb-lost {
  margin-bottom: var(--space-2);
  font-size: var(--text-xs);
}
.ccb-lost-note {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--color-warning);
}
.ccb-lost-code {
  display: block;
  margin-top: var(--space-1);
  overflow: hidden;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ccb textarea {
  display: block;
  box-sizing: border-box;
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
  padding-block: 0;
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
