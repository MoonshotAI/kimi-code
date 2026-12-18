<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  FONT_SIZE_DEFAULTS,
  FONT_TARGET_SIZE_LIMITS,
  useFontPrefs,
  type FontTarget,
} from '@moonshot-ai/app-core/composables';
import { track } from '@moonshot-ai/app-client/contracts';
import { NumberInput } from '@moonshot-ai/app-ui';
import { FONT_HINT_KEYS, FONT_ROW_TITLE_KEYS } from './fontSettingsLabels';

const props = withDefaults(
  defineProps<{ target: FontTarget; sourcePanel?: 'settings' | 'mobile_settings' }>(),
  { sourcePanel: 'settings' },
);

const { t } = useI18n();
const { fontPrefs, setFontPref } = useFontPrefs();

const prefs = computed(() => fontPrefs.value[props.target]);
const limits = computed(() => FONT_TARGET_SIZE_LIMITS[props.target]);
const defaultSize = computed(() => FONT_SIZE_DEFAULTS[props.target]);
const title = computed(() => t(FONT_ROW_TITLE_KEYS[props.target]));

function onSize(value: number | null): void {
  const previous = prefs.value.size;
  setFontPref(props.target, { size: value });
  const size = prefs.value.size;
  if (size === previous) return;
  track('settings_changed', {
    key: `font-${props.target}-size`,
    value: size === null ? 'default' : String(size),
    source_panel: props.sourcePanel,
  });
}

</script>

<template>
  <div class="fs-row">
    <span class="fs-label">
      {{ t(FONT_ROW_TITLE_KEYS[target]) }}
      <span class="fs-hint">{{ t(FONT_HINT_KEYS[target]) }}</span>
    </span>
    <NumberInput
      class="fs-size"
      :model-value="prefs.size ?? defaultSize"
      :min="limits.min"
      :max="limits.max"
      :step="1"
      :placeholder="defaultSize"
      :aria-label="`${title} · ${t('settings.fontBaseSize')}`"
      @update:model-value="onSize"
    />
  </div>
</template>

<style scoped>
.fs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  width: 100%;
  min-height: 56px;
  padding: var(--space-3) var(--space-4);
  border-top: 0.5px solid var(--color-line);
  background: transparent;
}
.fs-row:first-child { border-top: none; }
.fs-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
  color: var(--color-text);
}
.fs-hint {
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 1.4;
  color: var(--color-text-faint);
}
.fs-size {
  width: 96px;
  flex: none;
}
@media (max-width: 560px) {
  .fs-row {
    flex-wrap: wrap;
    row-gap: var(--space-2);
  }
}
</style>
