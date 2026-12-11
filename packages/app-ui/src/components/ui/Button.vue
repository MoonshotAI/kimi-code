<script setup lang="ts">
import { computed } from 'vue';
import { formatShortcutKeys } from '@moonshot-ai/app-core/lib';
import Icon from './Icon.vue';
import Spinner from './Spinner.vue';

const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'text';
  danger?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  disabled?: boolean;
  loading?: boolean;
  type?: 'button' | 'submit' | 'reset';
  icon?: string;
  trailingIcon?: string;
  keys?: readonly string[];
}>(), {
  variant: 'primary',
  danger: false,
  size: 'md',
  type: 'button',
  icon: '',
  trailingIcon: '',
  keys: () => [],
});

const isDanger = computed(() => props.danger || props.variant === 'danger');

interface CapPart {
  id: string;
  text?: string;
  icon?: string;
}

const capParts = computed<CapPart[]>(() =>
  formatShortcutKeys(props.keys).flatMap((cap, index): CapPart[] => {
    const part: CapPart = cap.icon === undefined ? { id: cap.name, text: cap.text } : { id: cap.name, icon: cap.icon };
    return index === 0 ? [part] : [{ id: `plus-${index}`, icon: 'key-plus' }, part];
  }),
);
</script>

<template>
  <button
    class="ui-button"
    :class="[
      `ui-button--${variant}`,
      `ui-button--${size}`,
      {
        'is-loading': loading,
        'ui-button--danger': isDanger,
        'has-icon': Boolean(icon || trailingIcon),
      },
    ]"
    :type="type"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
  >
    <Spinner v-if="loading" size="md" class="ui-button__spinner" />
    <span class="ui-button__content" :aria-hidden="loading || undefined">
      <Icon v-if="icon" class="ui-button__icon" :name="icon" size="md" aria-hidden="true" />
      <slot />
      <Icon v-if="trailingIcon" class="ui-button__icon" :name="trailingIcon" size="md" aria-hidden="true" />
    </span>
    <span v-if="capParts.length > 0" class="ui-button__cap" :class="{ 'ui-button__cap--combo': capParts.length > 1 }" aria-hidden="true">
      <template v-for="part in capParts" :key="part.id">
        <span v-if="part.icon === undefined" class="ui-button__cap-text">{{ part.text }}</span>
        <span v-else class="ui-button__cap-key"><Icon :name="part.icon" size="md" /></span>
      </template>
    </span>
  </button>
</template>

<style scoped>
.ui-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  padding: 0 10px;
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-button);
  font-family: var(--font-ui);
  font-weight: var(--weight-medium);
  line-height: 20px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: none;
  transition: background var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}
.ui-button:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring-strong);
}
.ui-button:disabled {
  cursor: not-allowed;
  box-shadow: none;
}

.ui-button--xs {
  height: 26px;
  min-width: 52px;
  padding: 0 var(--space-2);
  gap: 2px;
  font-size: var(--text-xs);
  line-height: 18px;
  border-radius: var(--radius-md);
}
.ui-button--xs.has-icon { padding-left: 6px; padding-right: var(--space-2); }
.ui-button--sm,
.ui-button--md {
  height: 32px;
  min-width: 62px;
  padding: 0 10px;
  gap: var(--space-1);
  font-size: var(--text-base);
  line-height: 20px;
  border-radius: var(--radius-button);
}
.ui-button--sm.has-icon,
.ui-button--md.has-icon { padding-left: var(--space-2); padding-right: 10px; }
.ui-button--lg {
  height: 44px;
  min-width: 72px;
  padding: 0 14px;
  gap: 6px;
  font-size: var(--text-lg);
  line-height: 24px;
  border-radius: var(--radius-lg);
}
.ui-button--lg.has-icon { padding-left: 10px; padding-right: var(--space-3); }

.ui-button__content {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: inherit;
}

.ui-button__content :deep(svg) { flex: none; }
.ui-button__icon { flex: none; width: 18px; height: 18px; }
.ui-button--xs .ui-button__icon { width: 16px; height: 16px; }
.ui-button--lg .ui-button__icon { width: 20px; height: 20px; }

.ui-button--primary {
  background: var(--color-text);
  color: var(--color-bg);
}
.ui-button--primary:not(:disabled):hover,
.ui-button--primary:not(:disabled):active {
  background: linear-gradient(var(--color-fill-on-inverted), var(--color-fill-on-inverted)), linear-gradient(var(--color-text), var(--color-text));
}
.ui-button--primary:disabled {
  background: var(--color-fill-3);
  color: var(--color-text-quaternary);
}

.ui-button--secondary {
  background: var(--color-fill-1);
  color: var(--color-text);
}
.ui-button--secondary:not(:disabled):hover,
.ui-button--secondary:not(:disabled):active {
  background-color: transparent;
  background-image: linear-gradient(var(--color-fill-1), var(--color-fill-1)), linear-gradient(var(--color-fill-1), var(--color-fill-1));
}
.ui-button--secondary:disabled {
  background: var(--color-fill-1);
  color: var(--color-text-quaternary);
}

.ui-button--outline {
  background: transparent;
  color: var(--color-text);
  border-color: var(--color-line);
}
.ui-button--outline:not(:disabled):hover,
.ui-button--outline:not(:disabled):active {
  background: var(--color-fill-1);
}
.ui-button--outline:disabled {
  background: transparent;
  color: var(--color-text-quaternary);
  border-color: var(--color-line);
}

.ui-button--primary.ui-button--danger {
  background: var(--color-danger);
  color: #ffffff;
}
.ui-button--primary.ui-button--danger:not(:disabled):hover,
.ui-button--primary.ui-button--danger:not(:disabled):active {
  background: linear-gradient(var(--color-fill-on-inverted), var(--color-fill-on-inverted)), linear-gradient(var(--color-danger), var(--color-danger));
}
.ui-button--primary.ui-button--danger:disabled {
  background: var(--color-fill-3);
  color: var(--color-text-quaternary);
}

.ui-button--secondary.ui-button--danger,
.ui-button--danger {
  background: var(--color-fill-1);
  color: var(--color-danger);
}
.ui-button--secondary.ui-button--danger:not(:disabled):hover,
.ui-button--secondary.ui-button--danger:not(:disabled):active,
.ui-button--danger:not(:disabled):hover,
.ui-button--danger:not(:disabled):active {
  background-color: transparent;
  background-image: linear-gradient(var(--color-fill-1), var(--color-fill-1)), linear-gradient(var(--color-fill-1), var(--color-fill-1));
}
.ui-button--secondary.ui-button--danger:disabled,
.ui-button--danger:disabled {
  background: var(--color-fill-1);
  color: var(--color-text-quaternary);
}

.ui-button--ghost {
  background: transparent;
  color: var(--color-text-muted);
  border-color: transparent;
}
.ui-button--ghost:not(:disabled):hover { background: var(--color-fill-1); color: var(--color-text-strong); }
.ui-button--ghost:disabled { color: var(--color-text-quaternary); }

.ui-button--text {
  height: auto;
  min-width: 0;
  padding: 0;
  background: transparent;
  border-color: transparent;
  border-radius: var(--radius-xs);
  color: var(--color-text-muted);
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.ui-button--text:not(:disabled):hover { color: var(--color-text); }
.ui-button--text:disabled { color: var(--color-text-quaternary); }

.ui-button.is-loading .ui-button__content,
.ui-button.is-loading .ui-button__cap { visibility: hidden; }
.ui-button__spinner {
  position: absolute;
  inset: 0;
  margin: auto;
  width: 18px;
  height: 18px;
  color: inherit;
}
.ui-button--xs .ui-button__spinner { width: 16px; height: 16px; }
.ui-button--lg .ui-button__spinner { width: 20px; height: 20px; }
.ui-button__spinner :deep(.ui-spinner__track) { stroke: currentColor; opacity: 0.3; }

.ui-button__cap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  min-width: 24px;
  height: 18px;
  padding: 0 3px;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  font-size: var(--text-xs);
  line-height: 18px;
}
.ui-button--primary .ui-button__cap {
  background: var(--color-fill-on-inverted);
}
.ui-button--primary:disabled .ui-button__cap {
  background: transparent;
}
.ui-button__cap--combo {
  padding: 0 4px;
}
.ui-button__cap-key {
  display: inline-flex;
  justify-content: center;
  flex: none;
}
.ui-button__cap--combo .ui-button__cap-key {
  width: 12px;
}
.ui-button__cap--combo .ui-button__cap-text + .ui-button__cap-key {
  margin-left: 2px;
}
.ui-button__cap :deep(.kw-icon) {
  flex: none;
  width: 18px;
  height: 18px;
}
</style>
