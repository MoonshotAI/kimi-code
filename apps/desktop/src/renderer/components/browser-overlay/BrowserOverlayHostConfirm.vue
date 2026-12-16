<script setup lang="ts">
import { onUnmounted } from 'vue';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { ConfirmDialog } from '@moonshot-ai/app-components';
import {
  browserOverlayHostConfirmOpen,
  observeBrowserOverlayHostConfirm,
  resolveBrowserOverlayHostConfirm,
} from '../../lib/browserOverlayDialog';

const { t } = useKimiI18n();
const stop = observeBrowserOverlayHostConfirm();
onUnmounted(stop);
</script>

<template>
  <ConfirmDialog
    :open="browserOverlayHostConfirmOpen"
    :title="t('browserReference.discardDraftTitle')"
    :message="t('browserReference.discardDraftMessage')"
    :confirm-label="t('browserReference.discardDraftConfirm')"
    :cancel-label="t('browserReference.discardDraftCancel')"
    variant="danger"
    size="sm"
    initial-focus="cancel"
    @confirm="resolveBrowserOverlayHostConfirm(true)"
    @cancel="resolveBrowserOverlayHostConfirm(false)"
  />
</template>
