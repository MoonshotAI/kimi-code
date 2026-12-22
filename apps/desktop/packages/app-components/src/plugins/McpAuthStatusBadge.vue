<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { McpAuthorizationViewState } from '@moonshot-ai/app-client/composables';
import StatusBadge from './StatusBadge.vue';

const props = defineProps<{ state: McpAuthorizationViewState }>();
const { t } = useI18n();

const badge = computed(() => {
  if (props.state.phase !== 'idle') {
    return {
      tone: 'muted' as const,
      loading: true,
      text: props.state.phase === 'resetting' ? t('plugins.resettingAuthorization') : t('plugins.authorizing'),
    };
  }
  if (props.state.status === 'oauth-authorized') {
    return { tone: 'success' as const, loading: false, text: t('plugins.authorized') };
  }
  return { tone: 'warning' as const, loading: false, text: t('plugins.pendingAuth') };
});
</script>

<template>
  <StatusBadge :tone="badge.tone" :text="badge.text" :loading="badge.loading" />
</template>
