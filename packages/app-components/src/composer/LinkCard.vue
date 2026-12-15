<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Input, Tooltip, isImeKeyEvent } from '@moonshot-ai/app-ui';
import { parseEditedLink, parseHttpUrl } from '@moonshot-ai/app-composer/features/link';
import type { LinkCardMount } from '@moonshot-ai/app-composer/transcript';

const props = defineProps<{ mount: LinkCardMount }>();

const { t } = useI18n();

const mode = ref(props.mount.initialMode);
const labelEl = ref<HTMLElement>();
const urlEl = ref<HTMLElement>();
const labelTruncated = ref(false);
const urlTruncated = ref(false);
const draftLabel = ref(props.mount.attrs.label);
const draftHref = ref(props.mount.attrs.href);
const labelInput = ref<InstanceType<typeof Input>>();
const labelFieldId = useId();
const urlFieldId = useId();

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

function openLink(): void {
  window.open(props.mount.attrs.href, '_blank', 'noopener');
}

function save(): void {
  const next = edited.value;
  if (next === null) return;
  props.mount.save({ ...next, customLabel: next.label !== props.mount.attrs.label ? true : undefined });
}

function onEnter(event: KeyboardEvent): void {
  if (!isImeKeyEvent(event)) save();
}

function onEscape(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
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
      />
      <span v-if="urlInvalid" class="link-card__error">{{ t('composer.linkEditInvalidUrl') }}</span>
    </div>
    <div v-if="mode === 'edit' || mount.editable" class="link-card__actions">
      <template v-if="mode === 'view'">
        <IconButton size="sm" :label="t('composer.linkRemove')" :tooltip="t('composer.linkRemove')" @click="mount.remove()">
          <Icon name="link-off" size="sm" />
        </IconButton>
        <Button variant="secondary" size="xs" @click="startEditing">{{ t('composer.linkEditTitle') }}</Button>
      </template>
      <template v-else>
        <Button variant="secondary" size="xs" @click="mount.close()">{{ t('common.cancel') }}</Button>
        <Button variant="primary" size="xs" :disabled="edited === null" @click="save">{{ t('composer.linkEditSave') }}</Button>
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
.link-card--edit .link-card__actions {
  gap: var(--space-2);
}
</style>
