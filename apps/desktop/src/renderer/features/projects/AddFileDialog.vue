<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useBackStep, useIsMobile } from '../../client/composables';
import { Button, Dialog, FormField, Input, Textarea, isImeKeyEvent } from '../../ui';
import { useDiscardQuestion } from './useDiscardQuestion';
import { webLink, type AddAnswer, type AddRequest } from './useFileAdding';

const props = defineProps<{ request?: AddRequest; busy?: boolean }>();
const emit = defineEmits<{ answer: [value: AddAnswer]; close: [] }>();

const { t } = useI18n();
const isMobile = useIsMobile();
const name = ref('');
const value = ref('');

watch(
  () => props.request,
  () => {
    name.value = '';
    value.value = props.request?.form === 'locate' ? (props.request.file?.path ?? '') : '';
  },
);

const form = computed(() => props.request?.form ?? 'link');
const title = computed(() =>
  form.value === 'locate'
    ? t('projectDetails.files.add.locateTitle', { name: props.request?.file?.name ?? '' })
    : t(`projectDetails.files.add.${form.value}Title`),
);
const badLink = computed(() => form.value === 'link' && value.value.trim() !== '' && webLink(value.value) === undefined);
const ready = computed(() => value.value.trim() !== '' && !badLink.value);

function submit(): void {
  if (ready.value && !props.busy) emit('answer', { name: name.value, value: value.value });
}

const leave = useDiscardQuestion(
  () => form.value === 'text' && value.value.trim() !== '',
  () => emit('close'),
);

useBackStep(() => props.request !== undefined, leave);

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  submit();
}
</script>

<template>
  <Dialog :open="request !== undefined" :title="title" initial-focus=".add-file-first input" @close="leave">
    <div class="add-file">
      <FormField
        v-if="form === 'link'"
        :label="t('projectDetails.files.add.address')"
        :error="badLink ? t('projectDetails.files.add.invalidLink') : undefined"
      >
        <Input
          v-model="value"
          class="add-file-first"
          :aria-label="t('projectDetails.files.add.address')"
          placeholder="https://"
          @keydown.enter="onEnter"
        />
      </FormField>
      <FormField v-if="form === 'link' || form === 'text'" :label="t('projectDetails.files.add.name')">
        <Input
          v-model="name"
          :class="{ 'add-file-first': form === 'text' }"
          :aria-label="t('projectDetails.files.add.name')"
          :placeholder="t('projectDetails.files.add.optional')"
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
      <Button variant="secondary" @click="emit('close')">{{ t('projectDetails.files.add.cancel') }}</Button>
      <Button :disabled="!ready" :loading="busy" @click="submit">
        {{ form === 'locate' ? t('projectDetails.files.locate') : t('projectDetails.files.add.confirm') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.add-file { display: flex; flex-direction: column; gap: 16px; }
</style>
