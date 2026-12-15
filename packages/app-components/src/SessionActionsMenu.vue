<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, MenuItem } from '@moonshot-ai/app-ui';
import { useSidebarTabs } from '@moonshot-ai/app-core/composables';
import type { SessionMenuAction, SessionMenuCopyTarget } from './sessionMenu';

const props = withDefaults(
  defineProps<{
    pinned: boolean;
    unread: boolean;
    stateTag?: 'open' | 'done';
    copied?: SessionMenuCopyTarget | null;
    copyFailed?: SessionMenuCopyTarget | null;
    linkCopyable?: boolean;
    showUnread?: boolean;
  }>(),
  { stateTag: undefined, copied: null, copyFailed: null, linkCopyable: false, showUnread: true },
);

const emit = defineEmits<{
  action: [action: SessionMenuAction, event: MouseEvent];
}>();

const { t } = useI18n();
const { sidebarTabs } = useSidebarTabs();

function fire(action: SessionMenuAction, event: MouseEvent): void {
  emit('action', action, event);
}

function copyLabel(target: SessionMenuCopyTarget, idleLabel: string): string {
  if (props.copyFailed === target) return t('sidebar.copyFailed');
  return props.copied === target ? t('sidebar.copied') : idleLabel;
}
</script>

<template>
  <MenuItem @click="fire('emoji', $event)">
    <Icon name="emoji" size="sm" />
    {{ t('sidebar.setEmoji') }}
  </MenuItem>
  <MenuItem v-if="props.showUnread" @click="fire('unread', $event)">
    <Icon name="mail" size="sm" />
    {{ t(props.unread ? 'sidebar.markRead' : 'sidebar.markUnread') }}
  </MenuItem>
  <MenuItem @click="fire('fork', $event)">
    <Icon name="git-fork" size="sm" />
    {{ t('sidebar.fork') }}
  </MenuItem>
  <MenuItem v-if="props.stateTag !== 'done'" @click="fire('reload', $event)">
    <Icon name="refresh" size="sm" />
    {{ t('sidebar.reload') }}
  </MenuItem>
  <MenuItem v-if="props.stateTag !== 'done'" @click="fire('pin', $event)">
    <Icon :name="props.pinned ? 'unpin' : 'pin'" size="sm" />
    {{ props.pinned ? t('sidebar.unpin') : t('sidebar.pin') }}
  </MenuItem>
  <MenuItem v-if="props.stateTag === 'done'" @click="fire('restore', $event)">
    <Icon name="undo" size="sm" />
    {{ t('sidebar.reopen') }}
  </MenuItem>
  <MenuItem v-else @click="fire('archive', $event)">
    <Icon :name="sidebarTabs ? 'state-done' : 'archive'" size="sm" />
    {{ sidebarTabs ? t('sidebar.markDone') : t('sidebar.archive') }}
  </MenuItem>
  <MenuItem @click="fire('rename', $event)">
    <Icon name="pencil" size="sm" />
    {{ t('sidebar.rename') }}
  </MenuItem>
  <MenuItem separator />
  <MenuItem :danger="props.copyFailed === 'id'" @click="fire('copyId', $event)">
    <Icon name="copy" size="sm" />
    {{ copyLabel('id', t('sidebar.copySessionId')) }}
  </MenuItem>
  <MenuItem v-if="props.linkCopyable" :danger="props.copyFailed === 'link'" @click="fire('copyLink', $event)">
    <Icon name="link" size="sm" />
    {{ copyLabel('link', t('sidebar.copySessionLink')) }}
  </MenuItem>
  <MenuItem @click="fire('export', $event)">
    <Icon name="download" size="sm" />
    {{ t('sidebar.export') }}
  </MenuItem>
  <MenuItem separator />
  <MenuItem danger @click="fire('delete', $event)">
    <Icon name="trash" size="sm" />
    {{ t('sidebar.delete') }}
  </MenuItem>
</template>
