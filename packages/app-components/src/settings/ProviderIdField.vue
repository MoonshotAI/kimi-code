<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Input } from '@moonshot-ai/app-ui';

const props = defineProps<{ editable: boolean }>();
const id = defineModel<string>({ required: true });
const emit = defineEmits<{ edited: [] }>();

const { t } = useI18n();
const editing = ref(false);
</script>

<template>
  <div class="pid">
    <div class="pid-line">
      <span class="pid-label">{{ t('providers.fieldProviderId') }}</span>
      <Input
        v-if="editing"
        v-model="id"
        class="pid-input"
        size="sm"
        autocomplete="off"
        spellcheck="false"
        @input="emit('edited')"
      />
      <template v-else>
        <code class="pid-value">{{ id }}</code>
        <Button v-if="props.editable" variant="text" size="sm" @click="editing = true">
          {{ t('providers.editProviderId') }}
        </Button>
      </template>
    </div>
    <div class="pid-hint">{{ t('providers.providerIdHint') }}</div>
  </div>
</template>

<style scoped>
.pid { display: flex; flex-direction: column; gap: 2px; }
.pid-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 24px;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.pid-label { flex: none; }
.pid-input { flex: 1; }
.pid-value {
  font-family: var(--font-mono);
  color: var(--color-text);
  word-break: break-all;
}
.pid-hint {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
</style>
