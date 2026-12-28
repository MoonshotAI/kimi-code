<script lang="ts">
import type { InjectionKey } from 'vue';

export const MarkdownImageUrlsKey: InjectionKey<(src: string) => { url: string; path?: string; convert?: boolean; onError?: () => void } | undefined> = Symbol('markdown-image-urls');
</script>

<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, watch, type ComponentPublicInstance } from 'vue';
import { ImageNode, type ImageNodeProps } from 'markstream-vue';
import { acquireLocalImage } from './lib/localImageUrls';
import { OpenMarkdownImageKey } from '../core/contracts';
import { MarkdownImageSizesKey } from './lib/imageSizes';

const props = defineProps<Omit<ImageNodeProps, 'node'> & { node?: ImageNodeProps['node'] }>();

const openImage = inject(OpenMarkdownImageKey, undefined);
const sizes = inject(MarkdownImageSizesKey, undefined);
const imageUrls = inject(MarkdownImageUrlsKey, undefined);
const nodeRef = ref<ComponentPublicInstance | null>(null);
const directImgRef = ref<HTMLImageElement | null>(null);
const loadedSrc = ref<string | null>(null);

const src = computed(() => props.node?.src ?? '');
const direct = computed(() => imageUrls?.(src.value));
const directSrc = ref<string>();
const displaySrc = computed(() => directSrc.value ?? src.value);
watch([() => direct.value?.url, () => direct.value?.convert] as const, ([url, convert], _, onCleanup) => {
  const display = url ? acquireLocalImage(url, { convert }) : undefined;
  directSrc.value = display?.url;
  if (display?.release) onCleanup(display.release);
}, { immediate: true });
const info = computed(() => (sizes && src.value ? sizes.lookup(src.value) : undefined));
const sizeStyle = computed(() => {
  const size = info.value?.size;
  if (!size) return undefined;
  return { '--md-image-width': `${size[0]}px`, '--md-image-ratio': `${size[0]} / ${size[1]}` };
});
const pending = computed(() => sizes !== undefined && !info.value?.size && (info.value?.pending === true || loadedSrc.value !== displaySrc.value));

function imageElement(): HTMLImageElement | null {
  if (directImgRef.value) return directImgRef.value;
  const root = nodeRef.value?.$el;
  return root instanceof Element ? root.querySelector('img') : null;
}

function remember(img: HTMLImageElement | null): void {
  if (!img || !src.value || img.getAttribute('src') !== displaySrc.value || !img.complete || img.naturalWidth === 0) return;
  loadedSrc.value = displaySrc.value;
  sizes?.remember(src.value, img.naturalWidth, img.naturalHeight);
}

onMounted(() => remember(imageElement()));
watch(displaySrc, () => {
  void nextTick(() => remember(imageElement()));
});

function imageAlt(): string | undefined {
  return props.node?.alt || props.node?.title || undefined;
}

function onLoad() {
  remember(imageElement());
}

function onError() {
  if (directSrc.value?.startsWith('blob:')) direct.value?.onError?.();
}

function onClick([event, src]: [event: Event, src: string]) {
  if (!openImage) return;
  openImage({
    src,
    path: direct.value?.path,
    alt: imageAlt(),
    originImg: event.target instanceof HTMLImageElement ? event.target : null,
  });
}

function onKeydown(event: KeyboardEvent) {
  if (!openImage || (event.key !== 'Enter' && event.key !== ' ')) return;
  const img = event.target instanceof HTMLImageElement ? event.target : null;
  if (!img) return;
  event.preventDefault();
  onClick([event, img.currentSrc || img.src]);
}
</script>

<template>
  <span
    v-if="node && directSrc"
    class="image-node-container"
    :class="{ 'md-image-sized': sizeStyle !== undefined, 'md-image-pending': pending }"
    :style="sizeStyle"
    :data-caption="node.title || undefined"
  >
    <img
      ref="directImgRef"
      :src="directSrc"
      :alt="imageAlt() ?? ''"
      :title="node.title || node.alt || undefined"
      class="image-node__img"
      :class="{ 'is-loaded': !pending, 'has-natural-size': !pending, 'cursor-pointer': !pending }"
      decoding="async"
      :tabindex="openImage ? 0 : undefined"
      @load="onLoad"
      @error="onError"
      @click="onClick([$event, directSrc])"
      @keydown="onKeydown"
    />
  </span>
  <ImageNode
    v-else-if="node"
    ref="nodeRef"
    v-bind="{ node, fallbackSrc, lazy, usePlaceholder }"
    :class="{ 'md-image-sized': sizeStyle !== undefined, 'md-image-pending': pending }"
    :style="sizeStyle"
    :data-caption="node.title || undefined"
    @load="onLoad"
    @click="onClick"
    @keydown="onKeydown"
  />
  <image v-else />
</template>
