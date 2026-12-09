<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import type { AppHelloWorldStatus } from '@moonshot-ai/app-core/api';
import { Banner, Button, Dialog, EmptyState, Spinner } from '@moonshot-ai/app-ui';

const props = defineProps<{
  open: boolean;
  sessionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const loading = ref(false);
const errorText = ref<string | null>(null);
const status = ref<AppHelloWorldStatus | null>(null);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function refresh(): Promise<void> {
  if (!props.sessionId) return;
  loading.value = true;
  errorText.value = null;
  try {
    status.value = await getKimiWebApi().getSessionHelloWorld(props.sessionId);
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function advance(): Promise<void> {
  if (!props.sessionId) return;
  loading.value = true;
  errorText.value = null;
  try {
    status.value = await getKimiWebApi().advanceSessionHelloWorld(props.sessionId, 'next');
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void refresh();
  },
  { immediate: true },
);
</script>

<template>
  <Dialog :open="open" :title="t('commands.helloWorld.panelTitle')" @close="emit('close')">
    <div class="hello-world-status">
      <div v-if="loading && status === null" class="hello-world-status__loading">
        <Spinner />
      </div>
      <Banner v-else-if="errorText !== null" variant="danger">
        {{ t('commands.helloWorld.panelLoadFailed', { message: errorText }) }}
      </Banner>
      <EmptyState
        v-else-if="status === null || !status.active"
        :title="t('commands.helloWorld.panelInactive')"
      />
      <EmptyState
        v-else-if="status.run === null"
        :title="t('commands.helloWorld.panelNoRun')"
      />
      <template v-else>
        <div class="hello-world-status__row">
          <span>{{ t('commands.helloWorld.panelStage') }}</span>
          <strong>{{ status.run.stage }}</strong>
        </div>
        <div class="hello-world-status__row">
          <span>{{ t('commands.helloWorld.panelTask') }}</span>
          <strong>{{ status.run.task ?? t('commands.helloWorld.panelNoTask') }}</strong>
        </div>
        <div class="hello-world-status__section">
          <h4>{{ t('commands.helloWorld.panelItems') }}</h4>
          <ul>
            <li v-for="item in status.run.items" :key="item.id">
              <span class="hello-world-status__mark">{{ item.done ? '✓' : '·' }}</span>
              <span>{{ item.id }}</span>
              <span v-if="item.evidence !== undefined" class="hello-world-status__evidence">
                {{ item.evidence }}
              </span>
            </li>
          </ul>
        </div>
        <div v-if="status.run.waivers.length > 0" class="hello-world-status__row">
          <span>{{ t('commands.helloWorld.panelWaivers') }}</span>
          <strong>{{ status.run.waivers.join(', ') }}</strong>
        </div>
      </template>
    </div>
    <template #foot>
      <Button variant="secondary" size="sm" :disabled="loading" @click="refresh">
        {{ t('commands.helloWorld.panelRefresh') }}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        :disabled="loading || status?.run === null || status?.run === undefined"
        @click="advance"
      >
        {{ t('commands.helloWorld.panelAdvance') }}
      </Button>
      <Button variant="secondary" @click="emit('close')">
        {{ t('commands.helloWorld.panelClose') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.hello-world-status {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 380px;
}

.hello-world-status__loading {
  display: flex;
  justify-content: center;
  padding: var(--space-4);
}

.hello-world-status__row {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: var(--text-sm);
}

.hello-world-status__section h4 {
  margin: 0 0 var(--space-2);
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
}

.hello-world-status__section ul {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--text-sm);
}

.hello-world-status__section li {
  display: flex;
  gap: var(--space-2);
}

.hello-world-status__mark {
  width: 12px;
  color: var(--color-accent);
}

.hello-world-status__evidence {
  color: var(--color-text-secondary);
}
</style>
