<script setup lang="ts">
defineProps<{ title?: string; hint?: string; note?: string; grow?: boolean }>();
</script>

<template>
  <section class="section" :class="{ 'is-grow': grow }">
    <div v-if="title" class="head" :class="{ 'has-side': $slots.side }">
      <span class="heading">
        <h3>{{ title }}</h3>
        <span v-if="hint" class="ps-hint">{{ hint }}</span>
      </span>
      <slot name="side" />
    </div>
    <slot />
    <p v-if="note" class="ps-hint ps-under">{{ note }}</p>
  </section>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.section { flex: none; padding: var(--space-4) 0; }
.section:first-child { padding-top: 0; }
.section.is-grow { flex: 1 0 auto; display: flex; flex-direction: column; padding-bottom: var(--space-1); }
.head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 21px; margin-bottom: var(--space-3); }
.head.has-side { min-height: 28px; margin: -5px 0 7px; }
.heading { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--space-2); min-width: 0; }
h3 { margin: 0; font-size: var(--text-base); font-weight: var(--weight-medium); line-height: 21px; color: var(--color-text); overflow-wrap: anywhere; }
</style>
