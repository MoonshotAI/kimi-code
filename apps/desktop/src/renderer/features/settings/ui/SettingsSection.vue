<script setup lang="ts">
defineProps<{
  title?: string;
  titleSuffix?: string;
  description?: string;
}>();
</script>

<template>
  <section class="settings-section">
    <header v-if="title || description || $slots.action" class="settings-section__head">
      <div class="settings-section__titles">
        <h3 v-if="title" class="settings-section__title">
          {{ title }}<span v-if="titleSuffix" class="settings-section__title-suffix">{{ titleSuffix }}</span>
        </h3>
        <p v-if="description" class="settings-section__description">{{ description }}</p>
      </div>
      <div v-if="$slots.action" class="settings-section__action"><slot name="action" /></div>
    </header>
    <div v-if="$slots.default" class="settings-section__list"><slot /></div>
  </section>
</template>

<style scoped>
.settings-section {
  font-family: var(--font-ui);
}
.settings-section + .settings-section {
  margin-top: calc(var(--space-6) + var(--space-1));
}
.settings-section__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}
.settings-section__head + .settings-section__list {
  margin-top: var(--space-2);
}
.settings-section__titles {
  min-width: 0;
}
.settings-section__title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: var(--space-6);
  color: var(--color-text);
}
.settings-section__title-suffix {
  margin-left: var(--space-2);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.settings-section__description {
  margin: calc(2px * var(--ui-density)) 0 0;
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.settings-section__action {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
}
.settings-section__list > :deep(* + *) {
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
}
</style>
