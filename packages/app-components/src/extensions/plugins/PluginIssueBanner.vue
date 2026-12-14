<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon } from '@moonshot-ai/app-ui';
import '../extensionsError.css';

withDefaults(defineProps<{
  title: string;
  hint?: string;
  actionLabel: string;
  actionBusy?: boolean;
  tone?: 'warning' | 'danger';
  errorText?: string;
}>(), {
  hint: '',
  actionBusy: false,
  tone: 'warning',
  errorText: undefined,
});

const emit = defineEmits<{ action: [] }>();
const { t } = useI18n();
const detailsOpen = ref(false);
</script>

<template>
  <section class="plugin-issue" :class="`plugin-issue--${tone}`" role="alert">
    <div class="plugin-issue__head">
      <Icon name="alert-triangle" size="md" class="plugin-issue__icon" />
      <h4 class="plugin-issue__title">{{ title }}</h4>
      <Button size="xs" variant="secondary" :loading="actionBusy" @click="emit('action')">
        {{ actionLabel }}
      </Button>
    </div>
    <p v-if="hint" class="plugin-issue__hint">{{ hint }}</p>
    <template v-if="errorText">
      <button
        type="button"
        class="plugin-issue__toggle"
        :aria-expanded="detailsOpen"
        @click="detailsOpen = !detailsOpen"
      >
        <span>{{ t('extensions.errorInfo') }}</span>
        <Icon name="chevron-down" size="sm" class="plugin-issue__chevron" :class="{ 'is-open': detailsOpen }" />
      </button>
      <pre v-if="detailsOpen" class="ext-error-raw">{{ errorText }}</pre>
    </template>
  </section>
</template>

<style scoped>
.plugin-issue {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 24px;
  padding: 12px 16px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: transparent;
  box-sizing: border-box;
}

.plugin-issue__head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.plugin-issue__icon {
  flex: none;
}

.plugin-issue--warning .plugin-issue__icon {
  color: var(--color-warning);
}

.plugin-issue--danger .plugin-issue__icon {
  color: var(--color-danger);
}

.plugin-issue__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.plugin-issue__hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-issue__toggle {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 2px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  cursor: pointer;
}

.plugin-issue__toggle:hover {
  color: var(--color-text);
}

.plugin-issue__chevron {
  transition: transform var(--duration-base) var(--ease-out);
}

.plugin-issue__chevron.is-open {
  transform: rotate(180deg);
}
</style>
