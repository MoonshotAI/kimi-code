<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button } from '@moonshot-ai/app-ui';

withDefaults(defineProps<{
  actionLabel?: string;
  busy?: boolean;
  authorizationUrl?: string;
  showCancel?: boolean;
}>(), {
  actionLabel: undefined,
  busy: false,
  authorizationUrl: undefined,
  showCancel: false,
});

const emit = defineEmits<{ action: []; cancel: [] }>();
const { t } = useI18n();

function openAuthorizationUrl(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <Button
    v-if="authorizationUrl"
    size="xs"
    variant="secondary"
    @click="openAuthorizationUrl(authorizationUrl)"
  >
    {{ t('plugins.openAuthorizationLink') }}
  </Button>
  <Button
    v-if="showCancel"
    size="xs"
    variant="secondary"
    @click="emit('cancel')"
  >
    {{ t('plugins.cancelAuthorization') }}
  </Button>
  <Button
    v-else-if="actionLabel"
    size="xs"
    variant="secondary"
    :loading="busy"
    @click="emit('action')"
  >
    {{ actionLabel }}
  </Button>
</template>
