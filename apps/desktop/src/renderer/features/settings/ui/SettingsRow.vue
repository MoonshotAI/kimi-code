<script lang="ts">
export type SettingsRowLines = 'one' | 'two';
export type SettingsRowTone = 'neutral' | 'warning' | 'danger';
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '../../../ui';

const props = withDefaults(
  defineProps<{
    lines?: SettingsRowLines;
    tone?: SettingsRowTone;
    label?: string;
    description?: string;
    interactive?: boolean;
    disabled?: boolean;
    as?: 'div' | 'label';
  }>(),
  {
    lines: 'one',
    tone: 'neutral',
    interactive: false,
    disabled: false,
    as: 'div',
  },
);

const hintIcon = computed(() => {
  if (props.tone === 'danger') return 'exclamation';
  if (props.tone === 'warning') return 'alert-triangle';
  return null;
});
const clickable = computed(() => props.interactive && !props.disabled);

function onKeydown(event: KeyboardEvent): void {
  if (!clickable.value || event.target !== event.currentTarget) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).click();
}
</script>

<template>
  <component
    :is="as"
    class="settings-row"
    :class="[`settings-row--${lines === 'two' ? 'two-line' : 'one-line'}`, `settings-row--${tone}`, { 'is-interactive': interactive, 'settings-row-hover': interactive, 'is-disabled': disabled }]"
    :role="clickable ? 'button' : undefined"
    :tabindex="clickable ? 0 : undefined"
    :aria-disabled="interactive && disabled ? true : undefined"
    @keydown="onKeydown"
  >
    <div class="settings-row__main">
      <span v-if="$slots.lead" class="settings-row__lead"><slot name="lead" /></span>
      <div class="settings-row__label">
        <slot>
          <div v-if="label" class="settings-row__title">{{ label }}</div>
          <div v-if="description" class="settings-row__hint">
            <span v-if="hintIcon" class="settings-row__hint-icon" aria-hidden="true">
              <Icon :name="hintIcon" size="md" />
            </span>
            <span class="settings-row__hint-text">{{ description }}</span>
          </div>
        </slot>
      </div>
    </div>
    <div v-if="$slots.trail" class="settings-row__trail"><slot name="trail" /></div>
  </component>
</template>

<style scoped src="../row-hover.css"></style>

<style scoped>
.settings-row {
  display: flex;
  align-items: center;
  gap: var(--space-6);
  font-family: var(--font-ui);
}
.settings-row--one-line { min-height: calc(42px * var(--ui-density)); padding: calc(11px * var(--ui-density)) 0; }
.settings-row--two-line { min-height: calc(62px * var(--ui-density)); padding: var(--space-3) 0; }

.settings-row.is-interactive { cursor: pointer; }
.settings-row.is-disabled { cursor: default; }

.settings-row__main {
  display: flex;
  align-items: center;
  gap: calc(10px * var(--ui-density));
  flex: 1;
  min-width: 0;
}
.settings-row__lead {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.settings-row__label {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: 560px;
}
.settings-row__title {
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
  color: var(--color-text);
}
.settings-row__hint {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
  font-size: var(--text-xs);
  line-height: calc(18px * var(--ui-density));
  color: var(--color-text-faint);
}
.settings-row__hint-icon {
  display: inline-flex;
  align-items: center;
  height: calc(18px * var(--ui-density));
  flex: none;
}
.settings-row__hint-text {
  flex: 1;
  min-width: 0;
}
.settings-row--warning .settings-row__hint { color: var(--color-warning); }
.settings-row--danger .settings-row__hint { color: var(--color-danger); }

.settings-row.is-disabled .settings-row__title,
.settings-row.is-disabled .settings-row__hint { color: var(--color-text-quaternary); }

.settings-row__trail {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
}
.settings-row__trail :deep(.ui-select) {
  width: auto;
  max-width: min(320px, 50vw);
}
</style>
