<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';

const props = withDefaults(defineProps<{
  src?: string;
  icon?: IconName;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}>(), {
  src: undefined,
  icon: 'plugin',
  size: 'md',
});

const failed = ref(false);
watch(() => props.src, () => {
  failed.value = false;
});

const hasImage = computed(() => Boolean(props.src) && !failed.value);
</script>

<template>
  <span class="plugin-icon" :class="`plugin-icon--${size}`">
    <img
      v-if="hasImage"
      class="plugin-icon__image"
      :src="src"
      alt=""
      @error="failed = true"
    >
    <Icon v-else :name="icon" :size="size === 'lg' ? 'lg' : size === 'sm' ? 'sm' : 'md'" />
  </span>
</template>

<style scoped>
.plugin-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  overflow: hidden;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  box-sizing: border-box;
}

.plugin-icon--xs {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-xs);
}

.plugin-icon--sm {
  width: 32px;
  height: 32px;
}

.plugin-icon--md {
  width: 32px;
  height: 32px;
}

.plugin-icon--lg {
  width: 48px;
  height: 48px;
}

.plugin-icon__image {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
</style>
