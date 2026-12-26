<script setup lang="ts">
import { onBeforeUnmount } from 'vue';
import DeleteThreadsDialog from './DeleteThreadsDialog.vue';
import { threadDeletionRequest as request } from './threadDeletion';

onBeforeUnmount(() => request.value?.finish([]));
</script>

<template>
  <DeleteThreadsDialog
    v-if="request"
    :project-id="request.projectId"
    :session-id="request.sessionId"
    :thread-ids="request.threadIds"
    @done="request?.finish($event)"
    @close="request?.finish([])"
  />
</template>
