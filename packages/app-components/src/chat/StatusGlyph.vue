<script setup lang="ts">
import { Icon, Spinner } from '@moonshot-ai/app-ui';

export type StatusGlyphStatus = 'pending' | 'run' | 'current' | 'done' | 'fail';

const props = defineProps<{ status: StatusGlyphStatus }>();
</script>

<template>
  <span class="status-glyph" :class="`s-${props.status}`" aria-hidden="true">
    <Spinner v-if="props.status === 'run'" size="md" />
    <svg v-else-if="props.status === 'current'" class="sg-current" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8" opacity="0.35" />
      <circle cx="12" cy="12" r="4.8" fill="currentColor" />
    </svg>
    <Icon v-else-if="props.status === 'pending'" name="circle-empty" size="md" />
    <Icon v-else-if="props.status === 'done'" name="circle-check-filled" size="md" />
    <Icon v-else name="close" size="sm" />
  </span>
</template>

<style scoped>
.status-glyph {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  user-select: none;
}
.status-glyph :deep(.kw-icon) {
  width: 18px;
  height: 18px;
}
.status-glyph .sg-current {
  display: block;
  width: 100%;
  height: 100%;
}
.status-glyph :deep(.ui-spinner) {
  color: inherit;
}
.status-glyph :deep(.ui-spinner__track),
.status-glyph :deep(.ui-spinner__arc) {
  stroke-width: 1.8;
}
.status-glyph.s-run,
.status-glyph.s-current { color: var(--color-text); }
.status-glyph.s-done { color: var(--color-fill-4); }
.status-glyph.s-fail { color: var(--color-danger); }
.status-glyph.s-pending { color: var(--color-fill-4); }
</style>
