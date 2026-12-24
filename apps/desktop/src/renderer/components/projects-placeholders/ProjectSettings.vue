<script setup lang="ts">
defineProps<{ projectId: string; tab?: string; pickFolder?: (defaultPath?: string) => Promise<string | undefined>; revealPath?: (path: string) => void }>();
</script>

<template><div class="project-placeholder" data-placeholder="ProjectSettings" /></template>
