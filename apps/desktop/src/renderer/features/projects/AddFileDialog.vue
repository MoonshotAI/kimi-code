<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useBackStep, useIsMobile } from '../../client/composables';
import { getClientApi } from '../../client/client';
import { Button, Dialog, FormField, Input, Spinner, Textarea, isImeKeyEvent } from '../../ui';
import { useDiscardQuestion } from './useDiscardQuestion';
import { webLink, type AddAnswer, type AddRequest } from './useFileAdding';

const URL_INPUT_DEBOUNCE_MS = 250;

const props = defineProps<{ request?: AddRequest; busy?: boolean }>();
const emit = defineEmits<{ answer: [value: AddAnswer]; close: [] }>();

const { t } = useI18n();
const isMobile = useIsMobile();
const name = ref('');
const value = ref('');
const nameEdited = ref(false);
const titleLoading = ref(false);

let titleTimer: ReturnType<typeof setTimeout> | undefined;
let titleController: AbortController | undefined;
let titleGeneration = 0;
let pastedUrl = false;

function cancelTitleFetch(): void {
  titleGeneration += 1;
  if (titleTimer !== undefined) clearTimeout(titleTimer);
  titleTimer = undefined;
  titleController?.abort();
  titleController = undefined;
  titleLoading.value = false;
}

function scheduleTitleFetch(delayMs: number): void {
  cancelTitleFetch();
  if (props.request?.form !== 'link') return;
  const url = webLink(value.value);
  if (url === undefined || nameEdited.value) return;
  name.value = '';
  titleLoading.value = true;
  const generation = titleGeneration;
  titleTimer = setTimeout(() => {
    titleTimer = undefined;
    if (generation !== titleGeneration || nameEdited.value) return;
    const controller = new AbortController();
    titleController = controller;
    void (async () => {
      try {
        const metadata = await getClientApi().getUrlMetadata(url, { signal: controller.signal });
        const title = metadata.title?.replace(/\s+/g, ' ').trim() ?? '';
        if (
          title !== ''
          && generation === titleGeneration
          && !controller.signal.aborted
          && !nameEdited.value
          && webLink(value.value) === url
        ) {
          name.value = title;
        }
      } catch {
      } finally {
        if (generation === titleGeneration) {
          titleLoading.value = false;
          titleController = undefined;
        }
      }
    })();
  }, delayMs);
}

watch(value, () => {
  const delay = pastedUrl ? 0 : URL_INPUT_DEBOUNCE_MS;
  pastedUrl = false;
  scheduleTitleFetch(delay);
}, { flush: 'sync' });

watch(
  () => props.request,
  () => {
    cancelTitleFetch();
    pastedUrl = false;
    nameEdited.value = false;
    name.value = '';
    value.value = props.request?.form === 'locate' ? (props.request.file?.path ?? '') : '';
  },
);

onBeforeUnmount(cancelTitleFetch);

const form = computed(() => props.request?.form ?? 'link');
const title = computed(() =>
  form.value === 'locate'
    ? t('projectDetails.files.add.locateTitle', { name: props.request?.file?.name ?? '' })
    : t(`projectDetails.files.add.${form.value}Title`),
);
const badLink = computed(() => form.value === 'link' && value.value.trim() !== '' && webLink(value.value) === undefined);
const ready = computed(() => value.value.trim() !== '' && !badLink.value);

function onNameInput(): void {
  nameEdited.value = true;
  cancelTitleFetch();
}

function onUrlPaste(): void {
  pastedUrl = true;
  queueMicrotask(() => {
    pastedUrl = false;
  });
}

function submit(): void {
  if (ready.value && !props.busy) {
    cancelTitleFetch();
    emit('answer', { name: name.value, value: value.value });
  }
}

const leave = useDiscardQuestion(
  () => form.value === 'text' && value.value.trim() !== '',
  () => emit('close'),
);

function closeDialog(): void {
  cancelTitleFetch();
  leave();
}

function cancelDialog(): void {
  cancelTitleFetch();
  emit('close');
}

useBackStep(() => props.request !== undefined, leave);

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  submit();
}
</script>

<template>
  <Dialog :open="request !== undefined" :title="title" initial-focus=".add-file-first input" @close="closeDialog">
    <div class="add-file">
      <FormField
        v-if="form === 'link'"
        :label="t('projectDetails.files.add.address')"
        :error="badLink ? t('projectDetails.files.add.invalidLink') : undefined"
        :reserve-message="false"
      >
        <Input
          v-model="value"
          class="add-file-first"
          :aria-label="t('projectDetails.files.add.address')"
          placeholder="https://"
          @paste="onUrlPaste"
          @keydown.enter="onEnter"
        />
      </FormField>
      <FormField
        v-if="form === 'link' || form === 'text'"
        :label="t('projectDetails.files.add.name')"
        :reserve-message="false"
      >
        <template #label-suffix>
          <Spinner v-if="titleLoading" class="add-file-title-spinner" size="xs" data-testid="link-title-loading" />
        </template>
        <Input
          v-model="name"
          :class="{ 'add-file-first': form === 'text' }"
          :aria-label="t('projectDetails.files.add.name')"
          :placeholder="t('projectDetails.files.add.optional')"
          @input="onNameInput"
          @keydown.enter="onEnter"
        />
      </FormField>
      <FormField v-if="form === 'text'" :label="t('projectDetails.files.add.text')">
        <Textarea
          v-model="value"
          :aria-label="t('projectDetails.files.add.text')"
          :rows="8"
          :resize="false"
          :placeholder="t('projectDetails.files.add.textPlaceholder')"
        />
      </FormField>
      <FormField v-if="form === 'file' || form === 'folder' || form === 'locate'" :label="t('projectDetails.files.add.path')">
        <Input
          v-model="value"
          class="add-file-first"
          :aria-label="t('projectDetails.files.add.path')"
          :placeholder="t(isMobile ? 'projectDetails.files.add.computerPath' : 'projectDetails.files.add.pathPlaceholder')"
          @keydown.enter="onEnter"
        />
      </FormField>
    </div>
    <template #foot>
      <Button variant="secondary" @click="cancelDialog">{{ t('projectDetails.files.add.cancel') }}</Button>
      <Button :disabled="!ready" :loading="busy" @click="submit">
        {{ form === 'locate' ? t('projectDetails.files.locate') : t('projectDetails.files.add.confirm') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.add-file { display: flex; flex-direction: column; gap: var(--space-4); }
.add-file-title-spinner { margin-left: 2px; }
</style>
