<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { SLASH_COMMANDS } from '@moonshot-ai/app-core/lib';
import { usePlugins } from '@moonshot-ai/app-client/composables';
import { Badge, Button, Dialog, Input } from '@moonshot-ai/app-ui';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  selectCommand: [cmd: string];
}>();

const { t, locale } = useI18n();
const { pluginCommands } = usePlugins({ locale });
const query = ref('');

const entries = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = [
    ...SLASH_COMMANDS.map((cmd) => ({
      name: cmd.name,
      desc: t(cmd.desc),
      plugin: false,
    })),
    ...pluginCommands.value.map((cmd) => ({
      name: `/${cmd.pluginId}:${cmd.name}`,
      desc: cmd.description,
      plugin: true,
    })),
  ];
  if (!q) return list;
  return list.filter((e) => e.name.toLowerCase().includes(q) || e.desc.toLowerCase().includes(q));
});
</script>

<template>
  <Dialog :open="open" :title="t('settings.toolsDialogs.helpTitle')" @close="emit('close')">
    <div class="help-dialog">
      <div class="help-dialog__shortcuts">
        <h4>{{ t('settings.toolsDialogs.helpShortcutsTitle') }}</h4>
        <ul>
          <li>{{ t('settings.toolsDialogs.helpShortcutOptimize') }}</li>
          <li>{{ t('settings.toolsDialogs.helpShortcutSteer') }}</li>
          <li>{{ t('settings.toolsDialogs.helpShortcutInterrupt') }}</li>
        </ul>
      </div>
      <Input v-model="query" :placeholder="t('settings.toolsDialogs.helpSearchPlaceholder')" />
      <div class="help-dialog__list">
        <button
          v-for="item in entries"
          :key="item.name"
          type="button"
          class="help-dialog__row"
          @click="emit('selectCommand', item.name); emit('close')"
        >
          <span class="help-dialog__cmd">
            <code>{{ item.name }}</code>
            <Badge v-if="item.plugin">plugin</Badge>
          </span>
          <span class="help-dialog__desc">{{ item.desc }}</span>
        </button>
      </div>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.help-dialog { display: flex; flex-direction: column; gap: var(--space-3); min-width: 480px; }
.help-dialog__shortcuts { padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.help-dialog__shortcuts h4 { margin: 0 0 var(--space-1); font-size: var(--text-sm); font-weight: var(--weight-semibold); }
.help-dialog__shortcuts ul { margin: 0; padding-left: var(--space-4); font-size: var(--text-xs); color: var(--color-text-muted); }
.help-dialog__list { display: flex; flex-direction: column; gap: 2px; max-height: 340px; overflow-y: auto; }
.help-dialog__row { display: flex; justify-content: space-between; gap: var(--space-3); padding: var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: inherit; cursor: pointer; text-align: left; }
.help-dialog__row:hover { background: var(--color-surface-elevated); }
.help-dialog__cmd { display: flex; align-items: center; gap: var(--space-1); flex-shrink: 0; font-weight: var(--weight-medium); }
.help-dialog__desc { font-size: var(--text-xs); color: var(--color-text-muted); text-align: right; }
</style>
