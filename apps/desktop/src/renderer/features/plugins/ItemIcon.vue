<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { isSafePluginImageUrl } from '../../core/lib';
import { Icon } from '../../ui';
import { ICONS, type IconName } from '../../ui/icons/icons';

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

const trimmedSrc = computed(() => (typeof props.src === 'string' ? props.src.trim() : ''));

const builtinIconName = computed<IconName | null>(() => {
  const candidate = trimmedSrc.value;
  if (candidate && Object.hasOwn(ICONS, candidate)) {
    return candidate as IconName;
  }
  return null;
});

const validImageSrc = computed<string | null>(() => {
  if (builtinIconName.value !== null) return null;
  const candidate = trimmedSrc.value;
  if (!candidate || !isSafePluginImageUrl(candidate)) return null;
  return candidate;
});

const iconSize = computed<'sm' | 'md' | 'lg'>(() =>
  props.size === 'lg' ? 'lg' : props.size === 'sm' ? 'sm' : 'md',
);
</script>

<template>
  <span class="plugin-icon" :class="`plugin-icon--${size}`">
    <Icon v-if="builtinIconName !== null" :name="builtinIconName" :size="iconSize" />
    <img
      v-else-if="validImageSrc && !failed"
      class="plugin-icon__image"
      :src="validImageSrc"
      alt=""
      @error="failed = true"
    >
    <Icon v-else :name="icon" :size="iconSize" />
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
