<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Input, Tooltip } from '@moonshot-ai/app-ui';

const props = withDefaults(defineProps<{ editable: boolean; error?: boolean }>(), { error: false });
const id = defineModel<string>({ required: true });
const emit = defineEmits<{ edited: [] }>();

const { t } = useI18n();
const editing = ref(false);

watch(() => props.error, (hasError) => {
  if (hasError) editing.value = true;
}, { immediate: true });
</script>

<template>
  <div class="pid">
    <span class="pid-label">{{ t('providers.fieldProviderId') }}</span>
    <Tooltip :text="t('providers.providerIdHint')">
      <span class="pid-info" tabindex="0" :aria-label="t('providers.providerIdHint')">
        <Icon name="info" size="sm" />
      </span>
    </Tooltip>
    <Input
      v-if="editing"
      v-model="id"
      class="pid-input"
      size="sm"
      :error="props.error"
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
</template>

<style scoped>
.pid {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 24px;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.pid-label { flex: none; }
.pid-info {
  display: inline-flex;
  flex: none;
  color: var(--color-text-faint);
  cursor: help;
}
.pid-info:hover,
.pid-info:focus-visible { color: var(--color-text-muted); }
.pid-input { flex: 1; }
.pid-value {
  font-family: var(--font-mono);
  color: var(--color-text);
  word-break: break-all;
}
</style>
