<script lang="ts">
import type { InjectionKey, Ref } from 'vue';

export const SettingsPageActionsKey: InjectionKey<Ref<HTMLElement | null>> = Symbol('SettingsPageActions');
</script>

<script setup lang="ts">
import { computed, inject } from 'vue';

const target = inject(SettingsPageActionsKey, null);
const host = computed(() => target?.value ?? null);
</script>

<template>
  <Teleport v-if="host" :to="host">
    <slot />
  </Teleport>
</template>
