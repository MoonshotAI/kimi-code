<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon } from '../../ui';
import './pluginsRow.css';

defineProps<{
  expanded: boolean;
  hiddenCount: number;
}>();

const emit = defineEmits<{ toggle: [] }>();
const { t } = useI18n();
</script>

<template>
  <button
    type="button"
    class="ext-toggle-row ext-row-hover"
    :aria-expanded="expanded"
    @click="emit('toggle')"
  >
    <span class="ext-toggle-row__icon">
      <Icon :name="expanded ? 'chevron-up' : 'chevron-down'" size="sm" />
    </span>
    <span class="ext-toggle-row__label">
      {{ expanded ? t('plugins.showLess') : t('plugins.showMoreCount', { count: hiddenCount }) }}
    </span>
  </button>
</template>

<style scoped>
.ext-toggle-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 44px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.ext-toggle-row:focus-within::before {
  opacity: 0;
}

.ext-toggle-row:hover::before {
  opacity: 1;
}

.ext-toggle-row:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.ext-toggle-row__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
}

.ext-toggle-row__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
