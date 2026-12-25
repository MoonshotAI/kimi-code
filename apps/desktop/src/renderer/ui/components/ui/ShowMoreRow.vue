<script setup lang="ts">
import { computed } from 'vue';
import { useKimiI18n } from '../../../i18n';
import Icon from './Icon.vue';
import Spinner from './Spinner.vue';

const props = withDefaults(defineProps<{
  expanded: boolean;
  count?: number;
  loading?: boolean;
  disabled?: boolean;
  divided?: boolean;
  iconColumnWidth?: number | string;
  expandLabel?: string;
  collapseLabel?: string;
}>(), {
  count: undefined,
  loading: false,
  disabled: false,
  divided: true,
  iconColumnWidth: 32,
  expandLabel: undefined,
  collapseLabel: undefined,
});

const emit = defineEmits<{ toggle: [] }>();
const { t } = useKimiI18n();

const label = computed(() => {
  if (props.expanded) return props.collapseLabel ?? t('common.showLess');
  if (props.expandLabel !== undefined) return props.expandLabel;
  return props.count === undefined
    ? t('common.showMore')
    : t('common.showMoreCount', { count: props.count });
});

const iconColumnStyle = computed(() => ({
  width: typeof props.iconColumnWidth === 'number' ? `${props.iconColumnWidth}px` : props.iconColumnWidth,
}));
</script>

<template>
  <button
    type="button"
    class="ui-show-more-row ui-quiet-row"
    :class="{ 'ui-show-more-row--divided': divided, 'is-loading': loading }"
    :aria-expanded="expanded"
    :aria-busy="loading || undefined"
    :disabled="disabled || loading"
    @click="emit('toggle')"
  >
    <span class="ui-show-more-row__icon" :style="iconColumnStyle" aria-hidden="true">
      <Spinner v-if="loading" size="sm" />
      <Icon v-else :name="expanded ? 'chevron-up' : 'chevron-down'" size="sm" />
    </span>
    <span class="ui-show-more-row__label">{{ label }}</span>
  </button>
</template>

<style scoped src="./quiet-row.css"></style>

<style scoped>
.ui-show-more-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 44px;
  padding: 0;
  border-radius: var(--radius-md);
  text-align: left;
  transition: var(--motion-hover);
}

.ui-show-more-row--divided::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: var(--p-hairline);
  background: var(--color-line);
}

.ui-show-more-row:disabled {
  cursor: default;
}

.ui-show-more-row__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.ui-show-more-row__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
