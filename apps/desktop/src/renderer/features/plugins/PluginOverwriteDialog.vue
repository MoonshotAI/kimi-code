<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { pluginOverwriteItems, type PluginOverwriteComparison } from '../../client/composables';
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
</script>

<template>
  <SameNameConfirmDialog
    :open="open"
    :title="t('plugins.addPluginOverwriteTitle')"
    :message="t('plugins.addPluginOverwriteMessage')"
    :confirm-label="t('plugins.addPluginOverwriteAction')"
    :items="items"
    :busy="busy"
    @confirm="emit('confirm')"
    @cancel="emit('cancel')"
  />
</template>
