<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useKimiI18n } from '../../../i18n';

withDefaults(defineProps<{
  size?: 'xs' | 'sm' | 'md' | 'lg';
  variant?: 'ring' | 'arc';
  label?: string;
}>(), {
  size: 'md',
  variant: 'ring',
});

const { t } = useKimiI18n();

const boxRef = ref<HTMLElement | null>(null);
let spin: Animation | undefined;
let reduceMotion: MediaQueryList | undefined;

function syncMotion(): void {
  const el = boxRef.value;
  if (!el) return;
  if (reduceMotion?.matches) {
    spin?.cancel();
    spin = undefined;
    return;
  }
  if (spin) return;
  spin = el.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], {
    duration: 850,
    iterations: Infinity,
  });
  spin.startTime = 0;
}

onMounted(() => {
  const el = boxRef.value;
  if (!el || typeof el.animate !== 'function') return;
  reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  reduceMotion.addEventListener('change', syncMotion);
  syncMotion();
});

onBeforeUnmount(() => {
  reduceMotion?.removeEventListener('change', syncMotion);
  reduceMotion = undefined;
  spin?.cancel();
  spin = undefined;
});
</script>

<template>
  <span
    ref="boxRef"
    class="ui-spinner"
    :class="[`ui-spinner--${size}`, `ui-spinner--${variant}`]"
    role="status"
    :aria-label="label ?? t('common.loading')"
  >
    <svg v-if="variant === 'arc'" class="ui-spinner__svg" viewBox="0 0 24 24" aria-hidden="true">
      <circle class="ui-spinner__track" cx="12" cy="12" r="9" />
      <circle class="ui-spinner__arc" cx="12" cy="12" r="9" />
    </svg>
    <span v-else class="ui-spinner__ring" aria-hidden="true" />
  </span>
</template>

<style scoped>
.ui-spinner { display: inline-flex; flex: none; color: var(--color-text-muted); }
.ui-spinner--xs { width: 14px; height: 14px; --spinner-inset: 4%; --spinner-thickness: 12%; }
.ui-spinner--sm { width: 16px; height: 16px; --spinner-inset: 6%; --spinner-thickness: 10%; }
.ui-spinner--md { width: 18px; height: 18px; --spinner-inset: 6%; --spinner-thickness: 10%; }
.ui-spinner--lg { width: 24px; height: 24px; --spinner-inset: 8.333%; --spinner-thickness: 8.333%; }

.ui-spinner__ring {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: conic-gradient(from 210deg, transparent 0deg, currentColor 330deg, transparent 330deg);
  --spinner-mask: radial-gradient(
    farthest-side,
    transparent calc(100% - var(--spinner-inset) - var(--spinner-thickness) - 0.5px),
    black calc(100% - var(--spinner-inset) - var(--spinner-thickness)),
    black calc(100% - var(--spinner-inset) - 0.5px),
    transparent calc(100% - var(--spinner-inset))
  );
  -webkit-mask: var(--spinner-mask);
  mask: var(--spinner-mask);
}

.ui-spinner--arc { color: var(--color-accent); }
.ui-spinner--arc > .ui-spinner__svg { display: block; width: 100%; height: 100%; }
.ui-spinner__track { fill: none; stroke: var(--color-line); stroke-width: 2.2; }
.ui-spinner__arc {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-dasharray: 56 56;
  stroke-dashoffset: 38;
}
</style>
