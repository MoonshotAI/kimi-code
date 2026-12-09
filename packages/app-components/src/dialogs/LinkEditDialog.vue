<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Field, Input, useImeComposition } from '@moonshot-ai/app-ui';
import { parseEditedLink, parseHttpUrl } from '@moonshot-ai/app-composer/features/link';
import { closeLinkEditDialog, linkEditDialogState } from './linkEditDialog';

const { t } = useI18n();
const { handleCompositionStart, handleCompositionEnd, isComposingKeyEvent } = useImeComposition();

const draftLabel = ref('');
const draftHref = ref('');
const labelInput = ref<InstanceType<typeof Input>>();

watch(linkEditDialogState, (state) => {
  draftLabel.value = state?.label ?? '';
  draftHref.value = state?.href ?? '';
}, { immediate: true });

const urlInvalid = computed(() => draftHref.value.trim() !== '' && parseHttpUrl(draftHref.value.trim()) === null);
const canSave = computed(() => parseEditedLink(draftHref.value, draftLabel.value) !== null);

function onOpenChange(open: boolean): void {
  if (!open) closeLinkEditDialog();
}

function onSave(): void {
  const state = linkEditDialogState.value;
  const parsed = parseEditedLink(draftHref.value, draftLabel.value);
  if (state === null || parsed === null) return;
  const labelChanged = parsed.label !== state.label;
  state.save({
    ...parsed,
    customLabel: labelChanged ? true : undefined,
  });
  closeLinkEditDialog();
}

function onRemove(): void {
  const state = linkEditDialogState.value;
  if (state === null) return;
  state.save(null);
  closeLinkEditDialog();
}

function onEnter(event: KeyboardEvent): void {
  if (isComposingKeyEvent(event)) return;
  onSave();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && isComposingKeyEvent(event)) event.stopPropagation();
}
</script>

<template>
  <Dialog
    :open="linkEditDialogState !== null"
    :title="t('composer.linkEditTitle')"
    panel-class="link-edit-dialog"
    :initial-focus="() => labelInput?.el ?? null"
    @update:open="onOpenChange"
  >
    <div class="link-edit-dialog__body">
      <Field :label="t('composer.linkEditTextField')">
        <Input
          ref="labelInput"
          v-model="draftLabel"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter.prevent.stop="onEnter"
          @keydown="onKeydown"
          @compositionstart="handleCompositionStart"
          @compositionend="handleCompositionEnd"
        />
      </Field>
      <Field
        :label="t('composer.linkEditUrlField')"
        :error="urlInvalid ? t('composer.linkEditInvalidUrl') : undefined"
      >
        <Input
          v-model="draftHref"
          type="url"
          :error="urlInvalid"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter.prevent.stop="onEnter"
          @keydown="onKeydown"
          @compositionstart="handleCompositionStart"
          @compositionend="handleCompositionEnd"
        />
      </Field>
    </div>
    <template #foot>
      <div class="link-edit-dialog__foot">
        <Button variant="ghost" @click="onRemove">{{ t('composer.linkRemove') }}</Button>
        <div class="link-edit-dialog__actions">
          <Button variant="secondary" @click="closeLinkEditDialog">{{ t('common.cancel') }}</Button>
          <Button variant="primary" :disabled="!canSave" @click="onSave">{{ t('composer.linkEditSave') }}</Button>
        </div>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.link-edit-dialog__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.link-edit-dialog__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: var(--space-2);
}
.link-edit-dialog__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
</style>

<style>
.ui-dialog.link-edit-dialog {
  width: min(520px, 100%);
}
</style>
