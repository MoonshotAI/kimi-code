<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  FONT_FOLLOWS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  useFontPrefs,
  type FontTarget,
} from '../../core/composables';
import { Icon, NumberInput } from '../../ui';
import { FONT_HINT_KEYS, FONT_TITLE_KEYS, useFontFamilyLabel } from './fontSettingsLabels';
import { SettingsRow } from './ui';
import { useFontSizePref } from './useFontSizePref';

const TERMINAL_SIZE_PLACEHOLDER = 13;

const props = defineProps<{ target: FontTarget }>();
const emit = defineEmits<{ open: [target: FontTarget, origin: HTMLElement] }>();

const { t } = useI18n();
const { fontPrefs } = useFontPrefs();
const displayFamily = useFontFamilyLabel();
const onSize = useFontSizePref(props.target);

const prefs = computed(() => fontPrefs.value[props.target]);
const showSizeInput = computed(() => props.target === 'terminal');
const followLabel = computed(() =>
  t(FONT_FOLLOWS[props.target] === 'code' ? 'settings.fontFollowCode' : 'settings.fontFollowUi'),
);

const summaryRef = ref<HTMLElement>();
const summaryWidth = ref(0);
let summaryObserver: ResizeObserver | undefined;
let measureContext: CanvasRenderingContext2D | null | undefined;

function summaryTextWidth(text: string, el: HTMLElement): number {
  if (measureContext === undefined) {
    try {
      measureContext = document.createElement('canvas').getContext('2d');
    } catch {
      measureContext = null;
    }
  }
  if (measureContext === null) return 0;
  const style = getComputedStyle(el);
  measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return measureContext.measureText(text).width;
}

const summaryText = computed(() => {
  const mode = prefs.value.mode;
  if (mode === 'same') return followLabel.value;
  const names = prefs.value.families.map(displayFamily);
  if (mode !== 'custom' || names.length === 0) {
    return t(mode === 'kimi' ? 'settings.fontKimiDefault' : 'settings.fontSystemDefault');
  }
  const width = summaryWidth.value;
  const el = summaryRef.value;
  if (names.length <= 1 || width <= 0 || el === undefined) return names.join(', ');
  for (let shown = names.length; shown >= 1; shown--) {
    const hidden = names.length - shown;
    const text = names.slice(0, shown).join(', ') + (hidden > 0 ? ` +${hidden}` : '');
    if (summaryTextWidth(text, el) <= width) return text;
  }
  return `+${names.length}`;
});

onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !summaryRef.value) return;
  summaryObserver = new ResizeObserver((entries) => {
    summaryWidth.value = entries[0]?.contentRect.width ?? 0;
  });
  summaryObserver.observe(summaryRef.value);
});
onUnmounted(() => summaryObserver?.disconnect());

function onOpen(event: MouseEvent): void {
  emit('open', props.target, event.currentTarget as HTMLElement);
}
</script>

<template>
  <SettingsRow
    lines="two"
    interactive
    :label="t(FONT_TITLE_KEYS[target])"
    :description="t(FONT_HINT_KEYS[target])"
    :aria-label="t(FONT_TITLE_KEYS[target])"
    :data-settings-subpage-origin="target"
    @click="onOpen"
  >
    <template #trail>
      <span v-if="showSizeInput" class="fs-size" @click.stop>
        <NumberInput
          size="sm"
          :model-value="prefs.size"
          :min="FONT_SIZE_MIN"
          :max="FONT_SIZE_MAX"
          :placeholder="TERMINAL_SIZE_PLACEHOLDER"
          :aria-label="t('settings.fontBaseSize')"
          @update:model-value="onSize"
        />
      </span>
      <span ref="summaryRef" class="fs-summary">
        <span class="fs-summary-fonts">{{ summaryText }}</span>
      </span>
      <span class="fs-chev" aria-hidden="true"><Icon name="chevron-right" size="sm" /></span>
    </template>
  </SettingsRow>
</template>

<style scoped>
.fs-size {
  display: inline-flex;
  width: 96px;
  flex: none;
}
.fs-summary {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
  max-width: 220px;
  text-align: right;
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
  color: var(--color-text-muted);
}
.fs-summary-fonts {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fs-chev {
  display: inline-flex;
  flex: none;
  margin-left: calc(-1 * var(--space-1));
  color: var(--color-text-faint);
}
</style>
