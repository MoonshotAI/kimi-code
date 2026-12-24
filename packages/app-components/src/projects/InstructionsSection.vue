<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Textarea } from '@moonshot-ai/app-ui';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import { reportFailure } from './reportFailure';

const props = defineProps<{ projectId: string; instructions: string }>();

const { t } = useI18n();
const editing = ref(false);
const saving = ref(false);
const draft = ref('');
const area = ref<InstanceType<typeof Textarea> | null>(null);
const editButton = ref<HTMLButtonElement | null>(null);

watch(
  () => props.projectId,
  () => {
    editing.value = false;
  },
);

async function edit(): Promise<void> {
  if (!editing.value) {
    draft.value = props.instructions;
    editing.value = true;
  }
  await nextTick();
  area.value?.el?.focus();
}
defineExpose({ edit });

async function close(): Promise<void> {
  editing.value = false;
  await nextTick();
  editButton.value?.focus();
}

async function save(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    await projectsStore().updateInstructions(props.projectId, draft.value.trim());
    await close();
  } catch (error) {
    reportFailure(t, error);
  } finally {
    saving.value = false;
  }
}

function onEscape(event: KeyboardEvent): void {
  if (event.isComposing || draft.value !== props.instructions) return;
  event.stopPropagation();
  void close();
}
</script>

<template>
  <section class="dt-section">
    <div class="dt-head">
      <h3 class="dt-title">{{ t('projectDetails.instructions.title') }}</h3>
      <button v-if="!editing" ref="editButton" type="button" class="dt-quiet" @click="edit">
        {{ instructions ? t('projectDetails.instructions.edit') : t('projectDetails.instructions.add') }}
      </button>
    </div>
    <template v-if="editing">
      <Textarea
        ref="area"
        v-model="draft"
        class="ins-area"
        size="sm"
        :rows="8"
        :resize="false"
        :aria-label="t('projectDetails.instructions.title')"
        :placeholder="t('projectDetails.instructions.placeholder')"
        @keydown.esc="onEscape"
      />
      <div class="ins-foot">
        <Button size="xs" variant="secondary" @click="close">{{ t('projectDetails.instructions.cancel') }}</Button>
        <Button size="xs" :loading="saving" @click="save">{{ t('projectDetails.instructions.save') }}</Button>
      </div>
    </template>
    <div v-else-if="instructions" class="ins-text">
      <p v-for="(line, index) in instructions.split('\n')" :key="index">{{ line }}</p>
    </div>
  </section>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.ins-text { line-height: 20px; overflow-wrap: anywhere; }
.ins-text p { margin: 0; }
.ins-text p + p { margin-top: 6px; }
.ins-text p:empty { height: 6px; }
.ui-textarea.ins-area { display: block; padding: 7px 10px; line-height: 20px; }
.ins-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
</style>
