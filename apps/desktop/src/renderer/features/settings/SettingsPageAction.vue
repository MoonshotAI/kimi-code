<script lang="ts">
import type { InjectionKey, Ref } from 'vue';

export const SettingsPageActionsKey: InjectionKey<Ref<HTMLElement | null>> = Symbol('SettingsPageActions');
export const SettingsPageSubtitleKey: InjectionKey<Ref<HTMLElement | null>> = Symbol('SettingsPageSubtitle');
</script>

<script setup lang="ts">
import { computed, inject } from 'vue';

const props = withDefaults(defineProps<{ slot?: 'actions' | 'subtitle' }>(), { slot: 'actions' });

const actionsTarget = inject(SettingsPageActionsKey, null);
const subtitleTarget = inject(SettingsPageSubtitleKey, null);
const host = computed(() =>
  (props.slot === 'subtitle' ? subtitleTarget?.value : actionsTarget?.value) ?? null,
);
</script>

<template>
  <Teleport v-if="host" :to="host">
    <slot />
  </Teleport>
</template>
