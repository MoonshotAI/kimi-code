<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { registerMenuSurface } from '../../composables/menuStack';
import { registerTooltipSurface } from '../../composables/tooltipStack';

const props = withDefaults(
  defineProps<{ role?: 'menu' | 'dialog' | 'listbox'; register?: boolean }>(),
  { role: 'menu', register: true },
);

const el = ref<HTMLElement>();
defineExpose({ el });

let releaseSurface: (() => void) | undefined;
onMounted(() => {
  if (!el.value) return;
  releaseSurface = props.register ? registerMenuSurface(el.value) : registerTooltipSurface();
});
onBeforeUnmount(() => releaseSurface?.());
</script>

<template>
  <div ref="el" class="ui-menu" :role="role">
    <slot />
  </div>
</template>

<style scoped>
.ui-menu {
  min-width: 180px;
  padding: var(--menu-pad);
  background: var(--color-menu-bg);
  -webkit-backdrop-filter: var(--p-menu-backdrop);
  backdrop-filter: var(--p-menu-backdrop);
  border: var(--p-hairline) solid var(--color-separator);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
  display: flex;
  flex-direction: column;
}
</style>
