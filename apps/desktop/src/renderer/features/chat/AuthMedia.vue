<script setup lang="ts">
import { ref } from 'vue';
import { useAuthorizedMediaUrl } from '../../client/composables';

const props = withDefaults(
  defineProps<{
    url: string;
    kind: 'image' | 'video';
    alt?: string;
    fileId?: string;
    sessionId?: string;
    mediaClass?: string;
    controls?: boolean;
    muted?: boolean;
  }>(),
  { mediaClass: 'u-img', controls: true, muted: false },
);

const mediaEl = ref<HTMLElement | null>(null);
const resolvedUrl = useAuthorizedMediaUrl(mediaEl, props);
</script>

<template>
  <video
    v-if="kind === 'video'"
    ref="mediaEl"
    :class="mediaClass"
    :src="resolvedUrl || undefined"
    :controls="controls"
    :muted="muted"
    playsinline
    preload="metadata"
  />
  <img
    v-else
    ref="mediaEl"
    :class="[mediaClass, { 'is-resolving': !resolvedUrl }]"
    :src="resolvedUrl || undefined"
    :alt="alt || ''"
    loading="lazy"
    decoding="async"
  />
</template>

<style scoped>
.is-resolving {
  visibility: hidden;
}
</style>
