<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread } from '@moonshot-ai/app-core/api';
import { Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { readOnlyCause, waitsForUsageLimit } from './threadPresentation';

export type ThreadMenuAction = 'rename' | 'markDone' | 'reopen' | 'stop' | 'retry' | 'continue' | 'allowChanges' | 'delete';

const props = withDefaults(defineProps<{ renamable?: boolean; roles?: readonly AppProjectRole[] }>(), { renamable: true, roles: () => [] });
const emit = defineEmits<{
  act: [action: ThreadMenuAction, thread: AppProjectThread];
  'update:target': [threadId: string | undefined];
}>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const thread = ref<AppProjectThread>();
const { open, menuStyle, showAnchored, openAt, close, focusFirstItem, onMenuKeydown } = useAnchoredMenu(menuRef);
let origin: HTMLElement | null = null;

const running = computed(() => ['working', 'queued', 'waiting_on_you'].includes(thread.value?.status ?? ''));

watch(open, (isOpen) => emit('update:target', isOpen ? thread.value?.id : undefined));

async function show(target: AppProjectThread, event: MouseEvent): Promise<void> {
  const same = open.value && thread.value?.id === target.id;
  close();
  if (same && event.type !== 'contextmenu') return;
  thread.value = target;
  origin = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  if (event.type === 'contextmenu') {
    event.preventDefault();
    await openAt(event.clientX, event.clientY);
  } else {
    await showAnchored(event, 'left');
  }
  if (event.detail === 0) focusFirstItem();
}

function closeToOrigin(): void {
  close();
  if (origin?.isConnected) origin.focus();
}

function act(action: ThreadMenuAction): void {
  const target = thread.value;
  close();
  if (target !== undefined) emit('act', action, target);
}

defineExpose({ show, close });
</script>

<template>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu v-if="open && thread" ref="menuRef" class="ui-menu-floating thread-menu" :style="menuStyle" @click.stop @keydown="onMenuKeydown($event, closeToOrigin)">
        <MenuItem v-if="props.renamable" @click="act('rename')"><Icon name="pencil" size="sm" />{{ t('projects.thread.rename') }}</MenuItem>
        <MenuItem v-if="running" @click="act('stop')"><Icon name="stop" size="sm" />{{ t('projects.thread.stop') }}</MenuItem>
        <MenuItem v-if="thread.status === 'failed' || waitsForUsageLimit(thread)" @click="act('retry')"><Icon name="refresh" size="sm" />{{ t('projects.thread.retry') }}</MenuItem>
        <MenuItem v-if="thread.status === 'interrupted' || thread.status === 'stopped'" @click="act('continue')"><Icon name="play" size="sm" />{{ t('projects.thread.continue') }}</MenuItem>
        <MenuItem v-if="thread.status === 'done'" @click="act('reopen')"><Icon name="undo" size="sm" />{{ t('projects.thread.reopen') }}</MenuItem>
        <MenuItem v-else @click="act('markDone')"><Icon name="check" size="sm" />{{ t('projects.thread.markDone') }}</MenuItem>
        <MenuItem v-if="readOnlyCause(thread, roles) === 'coordinator'" @click="act('allowChanges')"><Icon name="file-edit" size="sm" />{{ t('projects.thread.allowChanges') }}</MenuItem>
        <MenuItem separator />
        <MenuItem danger @click="act('delete')"><Icon name="trash" size="sm" />{{ t('projects.thread.delete') }}</MenuItem>
      </Menu>
    </Transition>
  </Teleport>
</template>
