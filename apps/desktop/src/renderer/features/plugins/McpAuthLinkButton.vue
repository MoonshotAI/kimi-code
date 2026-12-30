<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, IconButton } from '../../ui';

const props = defineProps<{ url: string }>();
const { t } = useI18n();

function open(): void {
  window.open(props.url, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <IconButton
    size="inline"
    :label="t('plugins.openAuthorizationLink')"
    :tooltip="t('plugins.openAuthorizationLink')"
    @click="open"
  >
    <Icon name="external-link" />
  </IconButton>
</template>
