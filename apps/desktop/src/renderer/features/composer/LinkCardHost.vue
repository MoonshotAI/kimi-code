<script setup lang="ts">
import LinkCard from './LinkCard.vue';
import { linkCardState } from './linkCard';
</script>

<template>
  <Teleport v-if="linkCardState" :key="linkCardState.id" :to="linkCardState.mount.container">
    <LinkCard :mount="linkCardState.mount" />
  </Teleport>
</template>
