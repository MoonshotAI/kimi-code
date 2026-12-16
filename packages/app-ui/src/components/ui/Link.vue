<script setup lang="ts">
withDefaults(defineProps<{
  href?: string;
  variant?: 'default' | 'muted';
  external?: boolean;
  underline?: boolean;
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
}>(), {
  variant: 'default',
  underline: false,
  disabled: false,
  type: 'button',
});
</script>

<template>
  <a
    v-if="href"
    class="ui-link"
    :class="[`ui-link--${variant}`, { 'ui-link--underline': underline }]"
    :href="href"
    :target="external ? '_blank' : undefined"
    :rel="external ? 'noopener noreferrer' : undefined"
  ><slot /></a>
  <button
    v-else
    class="ui-link"
    :class="[`ui-link--${variant}`, { 'ui-link--underline': underline }]"
    :type="type"
    :disabled="disabled"
  ><slot /></button>
</template>

<style scoped>
.ui-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-link);
  font: inherit;
  line-height: inherit;
  vertical-align: baseline;
  text-decoration: none;
  cursor: pointer;
  transition: color var(--duration-base) var(--ease-out);
}
.ui-link:hover:not(:disabled) { color: var(--color-link-hover); }
.ui-link--underline { text-decoration: underline; text-underline-offset: 2px; }
.ui-link:focus-visible { outline: none; box-shadow: var(--p-focus-ring); border-radius: var(--radius-xs); }
.ui-link:disabled { color: var(--color-text-quaternary); cursor: not-allowed; }
.ui-link--muted { color: var(--color-text-muted); }
.ui-link--muted:hover:not(:disabled) { color: var(--color-text); }
.ui-link--muted:disabled { color: var(--color-text-quaternary); }
</style>
