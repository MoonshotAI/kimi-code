<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button } from '../../ui';

withDefaults(defineProps<{
  actionLabel?: string;
  busy?: boolean;
  showCancel?: boolean;
}>(), {
  actionLabel: undefined,
  busy: false,
  showCancel: false,
});

const emit = defineEmits<{ action: []; cancel: [] }>();
const { t } = useI18n();
</script>

<template>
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
