<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Input, Link, Tooltip } from '../../ui';

const props = defineProps<{ editable: boolean }>();
const id = defineModel<string>({ required: true });
const emit = defineEmits<{ edited: [] }>();

const { t } = useI18n();
const editing = ref(false);
</script>

<template>
  <div class="pid">
    <span class="pid-label">{{ t('providers.fieldProviderId') }}</span>
    <Tooltip :text="t('providers.providerIdHint')">
      <span class="pid-info" tabindex="0" :aria-label="t('providers.providerIdHint')">
        <Icon name="info" size="md" />
      </span>
    </Tooltip>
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
      <span class="pid-value">{{ id }}</span>
      <Link v-if="props.editable" @click="editing = true">
        {{ t('providers.editProviderId') }}
      </Link>
    </template>
  </div>
</template>

<style scoped>
.pid {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 18px;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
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
  color: var(--color-text);
  word-break: break-all;
}
</style>
