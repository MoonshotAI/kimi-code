<script setup lang="ts">
defineProps<{ questions: { threadId: string; title: string; interaction: unknown }[]; index: number }>();
</script>

<template><div class="project-placeholder" data-placeholder="QuestionStrip" /></template>
