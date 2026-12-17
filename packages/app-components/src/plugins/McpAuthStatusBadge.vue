<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Spinner } from '@moonshot-ai/app-ui';
import type { McpAuthorizationViewState } from '@moonshot-ai/app-client/composables';
import './pluginsRow.css';

defineProps<{ state: McpAuthorizationViewState }>();

const { t } = useI18n();
</script>

<template>
  <span v-if="state.phase !== 'idle'" class="ext-status-badge ext-status-badge--muted">
    <Spinner size="sm" />
    {{ state.phase === 'resetting'
      ? t('plugins.resettingAuthorization')
      : t('plugins.authorizing') }}
  </span>
  <span v-else-if="state.status === 'oauth-authorized'" class="ext-status-badge ext-status-badge--success">
    <span class="ext-status-badge__dot" aria-hidden="true" />
    {{ t('plugins.authorized') }}
  </span>
  <span v-else class="ext-status-badge ext-status-badge--warning">
    <span class="ext-status-badge__dot" aria-hidden="true" />
    {{ t('plugins.pendingAuth') }}
  </span>
</template>
