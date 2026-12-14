<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { AppMcpEntry } from '@moonshot-ai/app-core/api';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';

defineProps<{
  entry?: AppMcpEntry;
  busy?: boolean;
}>();

const emit = defineEmits<{
  confirm: [entry: AppMcpEntry];
  cancel: [];
}>();

const { t } = useI18n();
</script>

<template>
  <ConfirmDialog
    :open="entry !== undefined"
    :title="t('extensions.mcp.deleteConfirmTitle')"
    :message="entry === undefined ? '' : t('extensions.mcp.deleteConfirmMessage', { name: entry.name })"
    :confirm-label="t('extensions.delete')"
    :loading="busy"
    variant="danger"
    size="sm"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(open) => { if (!open) emit('cancel'); }"
    @confirm="entry !== undefined && emit('confirm', entry)"
    @cancel="emit('cancel')"
  />
</template>
