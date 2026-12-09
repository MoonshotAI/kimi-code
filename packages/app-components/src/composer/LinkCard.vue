<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Input, Tooltip, useImeComposition } from '@moonshot-ai/app-ui';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { parseEditedLink, parseHttpUrl } from '@moonshot-ai/app-composer/features/link';
import type { LinkCardMount } from '@moonshot-ai/app-composer/transcript';

const COPY_FEEDBACK_MS = 1000;

const props = defineProps<{ mount: LinkCardMount }>();

const { t } = useI18n();
const { handleCompositionStart, handleCompositionEnd, isComposingKeyEvent } = useImeComposition();

const mode = ref(props.mount.initialMode);
const copied = ref(false);
const labelEl = ref<HTMLElement>();
const urlEl = ref<HTMLElement>();
const labelTruncated = ref(false);
const urlTruncated = ref(false);
const draftLabel = ref(props.mount.attrs.label);
const draftHref = ref(props.mount.attrs.href);
const labelInput = ref<InstanceType<typeof Input>>();
const labelFieldId = useId();
const urlFieldId = useId();
let copyTimer: number | undefined;

const urlInvalid = computed(() => draftHref.value.trim() !== '' && parseHttpUrl(draftHref.value.trim()) === null);
const edited = computed(() => parseEditedLink(draftHref.value, draftLabel.value));

const isTruncated = (el: HTMLElement | undefined): boolean => el !== undefined && el.scrollWidth > el.clientWidth;

function startEditing(): void {
  mode.value = 'edit';
  props.mount.setEditing(true);
  void nextTick(() => {
    labelInput.value?.focus();
    labelInput.value?.select();
  });
}

async function copyLink(): Promise<void> {
  if (!(await copyTextToClipboard(props.mount.attrs.href))) return;
  copied.value = true;
  window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    copied.value = false;
  }, COPY_FEEDBACK_MS);
}

function openLink(): void {
  window.open(props.mount.attrs.href, '_blank', 'noopener');
}

function save(): void {
  const next = edited.value;
  if (next === null) return;
  props.mount.save({ ...next, customLabel: next.label !== props.mount.attrs.label ? true : undefined });
}

function onEnter(event: KeyboardEvent): void {
  if (!isComposingKeyEvent(event)) save();
}

function onEscape(event: KeyboardEvent): void {
  if (isComposingKeyEvent(event)) return;
  event.preventDefault();
  props.mount.close();
}

onMounted(() => {
  if (mode.value === 'edit') {
    startEditing();
    return;
  }
  labelTruncated.value = isTruncated(labelEl.value);
  urlTruncated.value = isTruncated(urlEl.value);
});

onBeforeUnmount(() => window.clearTimeout(copyTimer));
</script>

<template>
  <div class="link-card" :class="{ 'link-card--edit': mode === 'edit' }">
    <div v-if="mode === 'view'" class="link-card__rows">
      <span class="link-card__key">{{ t('composer.linkTextLabel') }}</span>
      <Tooltip :text="labelTruncated ? mount.attrs.label : null">
        <span ref="labelEl" class="link-card__value">{{ mount.attrs.label }}</span>
      </Tooltip>
      <span class="link-card__key">{{ t('composer.linkUrlLabel') }}</span>
      <Tooltip :text="urlTruncated ? mount.attrs.href : null">
        <button ref="urlEl" type="button" class="link-card__value link-card__url" @click="openLink">{{ mount.attrs.href }}</button>
      </Tooltip>
    </div>
    <div v-else class="link-card__rows">
      <label class="link-card__key" :for="labelFieldId">{{ t('composer.linkEditTextField') }}</label>
      <Input
        :id="labelFieldId"
        ref="labelInput"
        v-model="draftLabel"
        size="sm"
        autocomplete="off"
        spellcheck="false"
        @keydown.enter.prevent.stop="onEnter"
        @keydown.esc.stop="onEscape"
        @compositionstart="handleCompositionStart"
        @compositionend="handleCompositionEnd"
      />
      <label class="link-card__key" :for="urlFieldId">{{ t('composer.linkEditUrlField') }}</label>
      <Input
        :id="urlFieldId"
        v-model="draftHref"
        size="sm"
        type="url"
        :error="urlInvalid"
        autocomplete="off"
        spellcheck="false"
        @keydown.enter.prevent.stop="onEnter"
        @keydown.esc.stop="onEscape"
        @compositionstart="handleCompositionStart"
        @compositionend="handleCompositionEnd"
      />
      <span v-if="urlInvalid" class="link-card__error">{{ t('composer.linkEditInvalidUrl') }}</span>
    </div>
    <div class="link-card__actions">
      <template v-if="mode === 'view'">
        <IconButton size="sm" :label="t('composer.linkCopy')" :tooltip="t('composer.linkCopy')" @click="copyLink">
          <Icon :name="copied ? 'check' : 'copy'" size="sm" />
        </IconButton>
        <IconButton v-if="mount.editable" size="sm" :label="t('composer.linkRemove')" :tooltip="t('composer.linkRemove')" @click="mount.remove()">
          <Icon name="close" size="sm" />
        </IconButton>
        <Button v-if="mount.editable" variant="secondary" size="sm" class="link-card__edit" @click="startEditing">{{ t('composer.linkEditTitle') }}</Button>
      </template>
      <template v-else>
        <Button variant="secondary" size="sm" @click="mount.close()">{{ t('common.cancel') }}</Button>
        <Button variant="primary" size="sm" :disabled="edited === null" @click="save">{{ t('composer.linkEditSave') }}</Button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.link-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: min(var(--p-link-card-w), calc(100vw - 2 * var(--p-mention-tip-vmargin) - 2 * var(--space-4)));
}
.link-card__rows {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  column-gap: var(--space-3);
  row-gap: var(--space-2);
  align-items: baseline;
}
.link-card--edit .link-card__rows {
  align-items: center;
}
.link-card__key {
  color: var(--color-text-muted);
  white-space: nowrap;
}
.link-card__value {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.link-card__url {
  display: block;
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-link);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.link-card__url:hover {
  color: var(--color-link-hover);
  text-decoration: underline;
}
.link-card__url:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.link-card__error {
  grid-column: 2;
  margin-top: calc(-1 * var(--space-1));
  color: var(--color-danger);
  font-size: var(--text-xs);
}
.link-card__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-1);
}
.link-card__edit {
  margin-left: var(--space-1);
}
.link-card--edit .link-card__actions {
  gap: var(--space-2);
}
</style>
