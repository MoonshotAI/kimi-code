<script lang="ts">
export type SettingsRowVariant = 'one-line' | 'two-line' | 'notice' | 'two-line-warning' | 'two-line-error';
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '../../../ui';

const props = withDefaults(
  defineProps<{
    variant?: SettingsRowVariant;
    label?: string;
    description?: string;
    interactive?: boolean;
    disabled?: boolean;
    as?: 'div' | 'label';
  }>(),
  {
    variant: 'one-line',
    interactive: false,
    disabled: false,
    as: 'div',
  },
);

const hintIcon = computed(() => {
  if (props.variant === 'two-line-error') return 'exclamation';
  if (props.variant === 'two-line-warning' || props.variant === 'notice') return 'alert-triangle';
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
    :class="[`settings-row--${variant}`, { 'is-interactive': interactive, 'is-disabled': disabled }]"
    :role="clickable ? 'button' : undefined"
    :tabindex="clickable ? 0 : undefined"
    :aria-disabled="interactive && disabled ? true : undefined"
    @keydown="onKeydown"
  >
    <div class="settings-row__main">
      <span v-if="$slots.lead" class="settings-row__lead"><slot name="lead" /></span>
      <div class="settings-row__label">
        <slot>
          <div v-if="variant !== 'notice' && label" class="settings-row__title">{{ label }}</div>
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

<style scoped>
.settings-row {
  display: flex;
  align-items: center;
  gap: var(--space-6);
  font-family: var(--font-ui);
}
.settings-row--one-line { min-height: 42px; padding: 11px 0; }
.settings-row--notice { min-height: 42px; padding: var(--space-3) 0; }
.settings-row--two-line,
.settings-row--two-line-warning,
.settings-row--two-line-error { min-height: 62px; padding: var(--space-3) 0; }

.settings-row.is-interactive { position: relative; cursor: pointer; }
.settings-row.is-interactive::before {
  content: '';
  position: absolute;
  inset: 0 calc(-1 * var(--space-2));
  border-radius: var(--radius-md);
  background: transparent;
  pointer-events: none;
  transition: background var(--duration-fast) var(--ease-out);
}
.settings-row.is-interactive:hover:not(.is-disabled)::before { background: var(--color-hover); }
.settings-row.is-disabled { cursor: default; }

.settings-row__main {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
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
  line-height: 20px;
  color: var(--color-text);
}
.settings-row__hint {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.settings-row__hint-icon {
  display: inline-flex;
  align-items: center;
  height: 18px;
  flex: none;
}
.settings-row__hint-text {
  flex: 1;
  min-width: 0;
}
.settings-row--notice .settings-row__hint,
.settings-row--two-line-warning .settings-row__hint { color: var(--color-warning); }
.settings-row--two-line-error .settings-row__hint { color: var(--color-danger); }

.settings-row.is-disabled .settings-row__title,
.settings-row.is-disabled .settings-row__hint { color: var(--color-text-quaternary); }

.settings-row__trail {
  position: relative;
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
