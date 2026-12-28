<script setup lang="ts">
import { computed, ref } from 'vue';
import Icon from './Icon.vue';
import IconButton from './IconButton.vue';
import Spinner from './Spinner.vue';

const props = withDefaults(defineProps<{
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'inline';
  tone?: 'neutral' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  label?: string;
  tooltip?: string;
  tooltipArrow?: boolean;
  keys?: string[];
  type?: 'button' | 'submit' | 'reset';
}>(), {
  size: 'md',
  tone: 'neutral',
  disabled: false,
  loading: false,
  type: 'button',
  keys: () => [],
});

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();

const SPINNER_SIZE = {
  xs: 'xs',
  sm: 'xs',
  md: 'sm',
  lg: 'md',
  inline: 'xs',
} as const;

const buttonRef = ref<InstanceType<typeof IconButton>>();
const spinnerSize = computed(() => SPINNER_SIZE[props.size]);

function onClick(event: MouseEvent): void {
  if (props.disabled || props.loading) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  emit('click', event);
}

defineExpose({
  el: computed(() => buttonRef.value?.el),
});
</script>

<template>
  <IconButton
    ref="buttonRef"
    :size="size"
    :tone="tone"
    :disabled="disabled"
    :label="label"
    :tooltip="tooltip"
    :tooltip-arrow="tooltipArrow"
    :keys="keys"
    :type="type"
    :aria-busy="loading || undefined"
    :aria-disabled="disabled || loading || undefined"
    @click="onClick"
  >
    <Spinner v-if="loading" :size="spinnerSize" />
    <Icon v-else name="refresh" />
  </IconButton>
</template>
