<script setup lang="ts">
import { useKimiI18n } from '../../../i18n';
import Icon from './Icon.vue';

withDefaults(defineProps<{
  label?: string;
  size?: 'xs' | 'sm';
}>(), {
  size: 'sm',
});

const emit = defineEmits<{ click: [] }>();
const { t } = useKimiI18n();
</script>

<template>
  <button
    type="button"
    class="ui-search-clear"
    :class="`ui-search-clear--${size}`"
    :aria-label="label ?? t('common.clearSearch')"
    @mousedown.prevent
    @click="emit('click')"
  >
    <span class="ui-search-clear__badge"><Icon name="close" size="sm" /></span>
  </button>
</template>

<style scoped>
.ui-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}
.ui-search-clear--sm { width: var(--icon-button-sm); height: var(--icon-button-sm); border-radius: var(--radius-md); }
.ui-search-clear--xs { width: var(--icon-button-xs); height: var(--icon-button-xs); border-radius: var(--radius-xs); }
.ui-search-clear--sm:hover { background: var(--color-hover); }
.ui-search-clear:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.ui-search-clear__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-full);
  background: var(--color-text-quaternary);
  color: var(--color-bg);
}
.ui-search-clear:hover .ui-search-clear__badge { background: var(--color-text-faint); }
.ui-search-clear__badge :deep(svg) { width: 10px; height: 10px; }
</style>
