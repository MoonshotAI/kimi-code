<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  pluginOverwriteItems,
  trackExtensionManageOverwriteDialog,
  type PluginOverwriteComparison,
} from '../../client/composables';
import SameNameConfirmDialog from './SameNameConfirmDialog.vue';

const props = withDefaults(defineProps<{
  open: boolean;
  comparison?: PluginOverwriteComparison;
  busy?: boolean;
}>(), {
  comparison: undefined,
  busy: false,
});

const emit = defineEmits<{ confirm: []; cancel: [] }>();
const { t } = useI18n();
const items = computed(() =>
  props.comparison === undefined ? undefined : pluginOverwriteItems(props.comparison, t),
);
let handled = false;

watch(
  () => props.open,
  (open) => {
    handled = false;
    if (open) trackExtensionManageOverwriteDialog({ targetType: 'plugin', action: 'view' });
  },
  { immediate: true },
);

function onConfirm(): void {
  if (handled || props.busy) return;
  handled = true;
  trackExtensionManageOverwriteDialog({ targetType: 'plugin', action: 'confirm' });
  emit('confirm');
}

function onCancel(): void {
  if (handled) return;
  handled = true;
  trackExtensionManageOverwriteDialog({ targetType: 'plugin', action: 'cancel' });
  emit('cancel');
}
</script>

<template>
  <SameNameConfirmDialog
    :open="open"
    :title="t('plugins.addPluginOverwriteTitle')"
    :message="t('plugins.addPluginOverwriteMessage')"
    :confirm-label="t('plugins.addPluginOverwriteAction')"
    :items="items"
    :busy="busy"
    @confirm="onConfirm"
    @cancel="onCancel"
  />
</template>
