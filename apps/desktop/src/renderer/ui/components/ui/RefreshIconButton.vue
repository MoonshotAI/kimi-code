<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { useSpinCycle } from '../../composables/useSpinCycle';
import Icon from './Icon.vue';
import IconButton from './IconButton.vue';

const props = withDefaults(defineProps<{
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'inline';
  tone?: 'default' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  label?: string;
  tooltip?: string;
  tooltipArrow?: boolean;
  keys?: string[];
  type?: 'button' | 'submit' | 'reset';
}>(), {
  size: 'md',
  tone: 'default',
  disabled: false,
  loading: false,
  type: 'button',
  keys: () => [],
});

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();

const buttonRef = ref<InstanceType<typeof IconButton>>();
const glyphRef = ref<HTMLElement | null>(null);
const { spinning } = useSpinCycle(toRef(props, 'loading'), glyphRef);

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
  spinning,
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
    <span ref="glyphRef" class="ui-refresh-icon-button__glyph" :data-spinning="spinning ? '' : undefined">
      <Icon name="refresh" />
    </span>
  </IconButton>
</template>

<style scoped>
.ui-refresh-icon-button__glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transform-origin: center;
}

.ui-refresh-icon-button__glyph :deep(svg) {
  display: block;
}
</style>
