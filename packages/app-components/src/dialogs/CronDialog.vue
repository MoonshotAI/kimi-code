<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppCronTask } from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { Banner, Badge, Button, Checkbox, Dialog, EmptyState, Field, Input, Spinner } from '@moonshot-ai/app-ui';

const formatErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const props = defineProps<{
  open: boolean;
  sessionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const tasks = ref<AppCronTask[]>([]);
const loading = ref(false);
const saving = ref(false);
const errorText = ref<string | null>(null);

const cronExpr = ref('*/5 * * * *');
const prompt = ref('');
const recurring = ref(true);

const canCreate = computed(() =>
  Boolean(props.sessionId) && !saving.value && cronExpr.value.trim().length > 0 && prompt.value.trim().length > 0,
);

async function refresh(): Promise<void> {
  if (!props.sessionId) return;
  loading.value = true;
  errorText.value = null;
  try {
    tasks.value = await getKimiWebApi().listCronTasks(props.sessionId);
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function createTask(): Promise<void> {
  if (!canCreate.value || !props.sessionId) return;
  saving.value = true;
  errorText.value = null;
  try {
    await getKimiWebApi().createCronTask(props.sessionId, {
      cron: cronExpr.value.trim(),
      prompt: prompt.value.trim(),
      recurring: recurring.value,
    });
    prompt.value = '';
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    saving.value = false;
  }
}

async function removeTask(id: string): Promise<void> {
  if (!props.sessionId) return;
  errorText.value = null;
  try {
    await getKimiWebApi().deleteCronTask(props.sessionId, id);
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  }
}

watch(
  () => [props.open, props.sessionId] as const,
  ([isOpen]) => {
    if (isOpen) void refresh();
  },
  { immediate: true },
);
</script>

<template>
  <Dialog :open="open" :title="t('settings.toolsDialogs.cronTitle')" @close="emit('close')">
    <div class="cron-dialog">
      <Banner v-if="errorText" variant="danger">{{ errorText }}</Banner>

      <div class="cron-dialog__form">
        <Field :label="t('settings.toolsDialogs.cronExprLabel')">
          <Input v-model="cronExpr" :placeholder="t('settings.toolsDialogs.cronExprPlaceholder')" />
        </Field>
        <Field :label="t('settings.toolsDialogs.cronPromptLabel')">
          <Input v-model="prompt" :placeholder="t('settings.toolsDialogs.cronPromptPlaceholder')" />
        </Field>
        <div class="cron-dialog__form-foot">
          <Checkbox v-model="recurring" :label="t('settings.toolsDialogs.cronRecurringLabel')" />
          <Button variant="primary" size="sm" :disabled="!canCreate" @click="createTask">
            {{ t('settings.toolsDialogs.cronCreate') }}
          </Button>
        </div>
      </div>

      <div v-if="loading && tasks.length === 0" class="cron-dialog__loading"><Spinner /></div>
      <EmptyState v-else-if="tasks.length === 0" :title="t('settings.toolsDialogs.cronEmpty')" />
      <div v-else class="cron-dialog__list">
        <div v-for="task in tasks" :key="task.id" class="cron-dialog__row">
          <div class="cron-dialog__info">
            <div class="cron-dialog__head">
              <Badge>{{ task.cron }}</Badge>
              <span v-if="task.humanSchedule" class="cron-dialog__sched">{{ task.humanSchedule }}</span>
            </div>
            <p class="cron-dialog__prompt">{{ task.prompt }}</p>
          </div>
          <Button variant="secondary" size="sm" @click="removeTask(task.id)">
            {{ t('settings.toolsDialogs.cronDelete') }}
          </Button>
        </div>
      </div>
    </div>
    <template #foot>
      <Button variant="secondary" size="sm" :disabled="loading" @click="refresh">
        {{ t('settings.toolsDialogs.refresh') }}
      </Button>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.cron-dialog { display: flex; flex-direction: column; gap: var(--space-3); min-width: 440px; }
.cron-dialog__form { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.cron-dialog__form-foot { display: flex; align-items: center; justify-content: space-between; margin-top: var(--space-1); }
.cron-dialog__loading { display: flex; justify-content: center; padding: var(--space-5); }
.cron-dialog__list { display: flex; flex-direction: column; gap: var(--space-2); max-height: 300px; overflow-y: auto; }
.cron-dialog__row { display: flex; justify-content: space-between; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.cron-dialog__info { min-width: 0; }
.cron-dialog__head { display: flex; gap: var(--space-2); align-items: center; }
.cron-dialog__sched { font-size: var(--text-xs); color: var(--color-text-muted); }
.cron-dialog__prompt { margin: var(--space-1) 0 0; font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
