<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import InlineRenameInput from '../../components/projects/InlineRenameInput.vue';
import type { AppProjectRole, AppProjectThread } from '../../core/api';
import { Icon, IconButton } from '../../ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import RoleIcon from './RoleIcon.vue';
import ThreadMark from './ThreadMark.vue';
import ThreadMenu, { type ThreadMenuAction } from './ThreadMenu.vue';
import ThreadSwitcher from './ThreadSwitcher.vue';
import { threadRole } from './threadPresentation';

const props = defineProps<{
  thread: AppProjectThread;
  threads: readonly AppProjectThread[];
  roles: readonly AppProjectRole[];
}>();
const emit = defineEmits<{
  switch: [threadId: string];
  rename: [title: string];
  act: [action: ThreadMenuAction, thread: AppProjectThread];
}>();

const { t } = useI18n();
const role = computed(() => threadRole(props.thread, props.roles));
const renaming = ref(false);
const renameDraft = ref('');
const pickRef = ref<HTMLButtonElement>();
const inputRef = ref<InstanceType<typeof InlineRenameInput>>();
const switcherRef = ref<InstanceType<typeof ThreadSwitcher> | null>(null);
const { open: switching, menuStyle: switcherStyle, toggleAnchored, close: closeMenu } = useAnchoredMenu(switcherRef);
const menuRef = ref<InstanceType<typeof ThreadMenu>>();
const menuOpen = ref(false);

watch(() => props.thread.id, () => {
  closeMenu();
  renaming.value = false;
});

function closeSwitcher(): void {
  closeMenu();
  pickRef.value?.focus();
}

function pick(threadId: string): void {
  closeSwitcher();
  if (threadId !== props.thread.id) emit('switch', threadId);
}

async function startRename(): Promise<void> {
  renameDraft.value = props.thread.title;
  renaming.value = true;
  await nextTick();
  inputRef.value?.focus();
  inputRef.value?.select();
}

function finishRename(save: boolean): void {
  if (!renaming.value) return;
  const title = renameDraft.value.trim();
  renaming.value = false;
  if (save && title !== '' && title !== props.thread.title) emit('rename', title);
}

function onAct(action: ThreadMenuAction, thread: AppProjectThread): void {
  if (action === 'rename') void startRename();
  else emit('act', action, thread);
}
</script>

<template>
  <div class="thread-title">
    <InlineRenameInput
      v-if="renaming"
      ref="inputRef"
      v-model="renameDraft"
      class="thread-title-input"
      :label="t('projects.thread.renameLabel')"
      :maxlength="120"
      @submit="finishRename(true)"
      @cancel="finishRename(false)"
      @blur="finishRename(true)"
    />
    <template v-else>
      <RoleIcon v-if="role" class="thread-title-role" :icon="role.icon" :color="role.color" />
      <button
        ref="pickRef"
        type="button"
        class="thread-title-pick"
        :class="{ 'is-open': switching }"
        aria-haspopup="dialog"
        :aria-expanded="switching"
        :data-hint="thread.title"
        @click="toggleAnchored($event, 'left')"
      ><span>{{ thread.title }}</span><ThreadMark v-if="thread.status === 'waiting_on_you'" status="waiting_on_you" :label="t('projects.status.waitingOnYou')" /><Icon class="thread-title-chevron" name="chevron-down" /></button>
      <Teleport to="body">
        <Transition name="ui-menu-pop">
          <ThreadSwitcher
            v-if="switching"
            ref="switcherRef"
            class="ui-menu-floating"
            :style="switcherStyle"
            :threads="threads"
            :roles="roles"
            :active-thread-id="thread.id"
            @select="pick"
            @close="closeSwitcher"
          />
        </Transition>
      </Teleport>
    </template>
    <IconButton size="sm" :label="t('projects.thread.more')" :tooltip="t('projects.thread.more')" :class="{ 'is-pressed': menuOpen }" aria-haspopup="menu" @click="menuRef?.show(thread, $event)">
      <Icon name="dots-horizontal" size="sm" />
    </IconButton>
    <ThreadMenu ref="menuRef" @act="onAct" @update:target="menuOpen = $event !== undefined" />
  </div>
</template>

<style scoped>
.thread-title { flex: 0 1 auto; min-width: 0; display: flex; align-items: center; gap: 2px; }
.thread-title-role { margin-left: 6px; }
.thread-title-pick {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.thread-title-pick:hover, .thread-title-pick.is-open { background: var(--color-hover); }
.thread-title-pick:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -1px; }
.thread-title-pick > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-title-chevron { flex: none; width: 12px; height: 12px; color: var(--color-text-muted); }
</style>
