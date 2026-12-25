<script setup lang="ts">
import { LogBlock } from '../../ui';

defineProps<{ text: string }>();
</script>

<template>
  <LogBlock :text="text" />
</template>
