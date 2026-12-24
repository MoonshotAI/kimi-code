<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectThread } from '@moonshot-ai/app-core/api';
import { Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

export type ThreadMenuAction = 'rename' | 'markDone' | 'reopen' | 'stop' | 'retry' | 'continue' | 'delete';

const props = withDefaults(defineProps<{ renamable?: boolean }>(), { renamable: true });
const emit = defineEmits<{
  act: [action: ThreadMenuAction, thread: AppProjectThread];
  'update:target': [threadId: string | undefined];
}>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const thread = ref<AppProjectThread>();
const { open, menuStyle, showAnchored, openAt, close } = useAnchoredMenu(menuRef);

const running = computed(() => ['working', 'queued', 'waiting_on_you'].includes(thread.value?.status ?? ''));

watch(open, (isOpen) => emit('update:target', isOpen ? thread.value?.id : undefined));

function show(target: AppProjectThread, at: HTMLElement | MouseEvent): void {
  const same = open.value && thread.value?.id === target.id;
  close();
  if (same) return;
  thread.value = target;
  if (at instanceof HTMLElement) void showAnchored(at);
  else openAt(at);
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
      <Menu v-if="open && thread" ref="menuRef" class="ui-menu-floating thread-menu" :style="menuStyle" @click.stop>
        <MenuItem v-if="props.renamable" @click="act('rename')"><Icon name="pencil" size="sm" />{{ t('projects.thread.rename') }}</MenuItem>
        <MenuItem v-if="running" @click="act('stop')"><Icon name="stop" size="sm" />{{ t('projects.thread.stop') }}</MenuItem>
        <MenuItem v-if="thread.status === 'failed'" @click="act('retry')"><Icon name="refresh" size="sm" />{{ t('projects.thread.retry') }}</MenuItem>
        <MenuItem v-if="thread.status === 'interrupted' || thread.status === 'stopped'" @click="act('continue')"><Icon name="play" size="sm" />{{ t('projects.thread.continue') }}</MenuItem>
        <MenuItem v-if="thread.status === 'done'" @click="act('reopen')"><Icon name="undo" size="sm" />{{ t('projects.thread.reopen') }}</MenuItem>
        <MenuItem v-else @click="act('markDone')"><Icon name="check" size="sm" />{{ t('projects.thread.markDone') }}</MenuItem>
        <MenuItem separator />
        <MenuItem danger @click="act('delete')"><Icon name="trash" size="sm" />{{ t('projects.thread.delete') }}</MenuItem>
      </Menu>
    </Transition>
  </Teleport>
</template>
