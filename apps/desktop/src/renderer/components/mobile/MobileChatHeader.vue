<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { BottomSheet } from '@moonshot-ai/app-components';
import { Button, Icon, IconButton, Input } from '@moonshot-ai/app-ui';

const props = withDefaults(
  defineProps<{
    title: string;
    subtitle?: string;
    showBack?: boolean;
    canManageSession?: boolean;
    pinned?: boolean;
  }>(),
  {
    subtitle: '',
    showBack: true,
    canManageSession: false,
    pinned: false,
  },
);

const emit = defineEmits<{
  back: [];
  rename: [title: string];
  togglePin: [];
  archive: [];
  deleteSession: [];
}>();

const { t } = useI18n();

const menuOpen = ref(false);
const renameOpen = ref(false);
const renameValue = ref('');

function startRename(): void {
  menuOpen.value = false;
  renameValue.value = props.title;
  renameOpen.value = true;
}

function submitRename(): void {
  const title = renameValue.value.trim();
  if (!title) return;
  emit('rename', title);
  renameOpen.value = false;
}
</script>

<template>
  <header class="m-nav-bar">
    <div class="mch-left">
      <IconButton
        v-if="showBack"
        class="mch-back"
        size="md"
        :label="t('mobile.back')"
        :aria-label="t('mobile.back')"
        @click="emit('back')"
      >
        <Icon name="chevron-left" size="lg" class="mch-back-icon" />
      </IconButton>
    </div>

    <div class="mch-center">
      <div class="mch-title">{{ title }}</div>
      <div v-if="subtitle" class="mch-sub">{{ subtitle }}</div>
    </div>

    <div class="mch-right">
      <IconButton
        v-if="canManageSession"
        class="mch-more-btn"
        size="md"
        :label="t('sidebar.options')"
        :aria-label="t('sidebar.options')"
        @click="menuOpen = true"
      >
        <Icon name="dots-horizontal" size="md" />
      </IconButton>
    </div>

    <Teleport to="body">
      <BottomSheet
        :model-value="menuOpen"
        :title="t('sidebar.options')"
        @update:model-value="menuOpen = $event"
      >
        <div class="mch-menu-list">
          <button type="button" class="m-sheet-row" @click="menuOpen = false; emit('togglePin')">
            <Icon name="pin" size="sm" />
            <span>{{ pinned ? t('sidebar.unpin') : t('sidebar.pin') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="startRename">
            <Icon name="pencil" size="sm" />
            <span>{{ t('sidebar.rename') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="menuOpen = false; emit('archive')">
            <Icon name="archive" size="sm" />
            <span>{{ t('sidebar.archive') }}</span>
          </button>
          <button
            type="button"
            class="m-sheet-row is-danger"
            @click="menuOpen = false; emit('deleteSession')"
          >
            <Icon name="trash" size="sm" />
            <span>{{ t('sidebar.delete') }}</span>
          </button>
        </div>
      </BottomSheet>

      <BottomSheet
        :model-value="renameOpen"
        :title="t('sidebar.rename')"
        @update:model-value="renameOpen = $event"
      >
        <div class="mch-rename-body">
          <Input v-model="renameValue" size="md" :placeholder="t('sidebar.rename')" @keydown.enter="submitRename" />
          <Button variant="primary" size="md" :disabled="!renameValue.trim()" @click="submitRename">
            {{ t('remoteControl.save') }}
          </Button>
        </div>
      </BottomSheet>
    </Teleport>
  </header>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.mch-left {
  display: flex;
  align-items: center;
  flex: none;
}
.mch-back {
  width: 40px;
  height: 44px;
}
.mch-back svg {
  width: 28px;
  height: 28px;
  stroke-width: 2.2;
}
.mch-center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.mch-title {
  font-size: 15px;
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mch-sub {
  font-size: 11px;
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mch-right {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
}
.mch-menu-list {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) var(--space-3);
}
.mch-rename-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
</style>
