<script setup lang="ts">
defineProps<{ open: boolean; defaultFolder?: string; onPickWorkspaceFolder?: () => Promise<string | undefined> }>();
</script>

<template><div class="project-placeholder" data-placeholder="NewProjectDialog" /></template>
