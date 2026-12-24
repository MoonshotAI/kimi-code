<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel } from '@moonshot-ai/app-core/api';
import { groupModelsByProvider, providerDisplayName } from '@moonshot-ai/app-core/lib';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import { Icon, Menu, MenuSearch } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { modelName } from './settings/format';

const props = defineProps<{
  models: AppModel[];
  used: readonly string[];
  problemOf: (id: string) => string | undefined;
  signedOut: (provider: string) => boolean;
}>();
const emit = defineEmits<{ add: [model: AppModel] }>();

const { t } = useI18n();
const listId = useId();
const button = ref<HTMLButtonElement | null>(null);
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const searchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);

const query = ref('');
const activeId = ref<string>();

const groups = computed(() => {
  const { providers } = modelsStore();
  const needle = query.value.trim().toLowerCase();
  const label = (provider: string) => providerDisplayName(provider, t, providers);
  const options = props.models
    .map((model) => ({ id: model.id, label: modelName(model), provider: model.provider, model }))
    .filter((option) => `${label(option.provider)} ${option.label} ${option.id}`.toLowerCase().includes(needle));
  return groupModelsByProvider(options, t).map((group) => ({
    ...group,
    label: label(group.provider),
    signedOut: props.signedOut(group.provider),
  }));
});
const isUsed = (id: string): boolean => props.used.includes(id);
const choices = computed(() => groups.value.flatMap((group) => group.options).filter((option) => !isUsed(option.id)));

watch(choices, (next) => {
  if (!next.some((option) => option.id === activeId.value)) activeId.value = next[0]?.id;
});

async function toggle(event: MouseEvent): Promise<void> {
  query.value = '';
  activeId.value = choices.value[0]?.id;
  await toggleAnchored(event, 'left');
  if (open.value) searchRef.value?.focus();
}

function focus(): void {
  button.value?.focus();
}
defineExpose({ focus });

function leave(): void {
  close();
  focus();
}

function pick(model: AppModel): void {
  leave();
  emit('add', model);
}

async function navigate(key: 'ArrowDown' | 'ArrowUp'): Promise<void> {
  const list = choices.value;
  if (list.length === 0) return;
  const index = list.findIndex((option) => option.id === activeId.value);
  activeId.value = list[(index + (key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]!.id;
  await nextTick();
  menuRef.value?.el?.querySelector('.is-active')?.scrollIntoView?.({ block: 'nearest' });
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    leave();
  } else if (event.key === 'Tab') {
    leave();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const active = choices.value.find((option) => option.id === activeId.value);
    if (active !== undefined) pick(active.model);
  }
}
</script>

<template>
  <button
    ref="button"
    type="button"
    class="add"
    :class="{ 'is-open': open }"
    aria-haspopup="dialog"
    :aria-expanded="open"
    @click="toggle"
  >
    <Icon name="plus" size="sm" />{{ t('projectDetails.roleModels.add') }}
  </button>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        role="dialog"
        class="ui-menu-floating role-model-menu"
        :aria-label="t('projectDetails.roleModels.add')"
        :style="menuStyle"
        @keydown="onKeydown"
      >
        <MenuSearch
          ref="searchRef"
          v-model="query"
          divider
          :placeholder="t('projectDetails.roleModels.search')"
          :controls="listId"
          :active-descendant="activeId === undefined ? undefined : `${listId}-${activeId}`"
          @navigate="navigate"
        />
        <div v-if="groups.length > 0" :id="listId" class="list" role="listbox" :aria-label="t('projectDetails.roleModels.title')">
          <div v-for="group in groups" :key="group.provider" role="group" :aria-label="group.label">
            <div class="provider">
              <span>{{ group.label }}</span>
              <span v-if="group.signedOut">{{ t('projectDetails.roleModels.signedOut') }}</span>
            </div>
            <div
              v-for="option in group.options"
              :id="`${listId}-${option.id}`"
              :key="option.id"
              class="option"
              :class="{ 'is-active': option.id === activeId, 'is-used': isUsed(option.id), 'is-off': problemOf(option.id) }"
              role="option"
              :aria-selected="isUsed(option.id)"
              :aria-disabled="isUsed(option.id)"
              :data-model="option.id"
              @mousemove="isUsed(option.id) || (activeId = option.id)"
              @click="isUsed(option.id) || pick(option.model)"
            >
              <span class="name">{{ option.label }}</span>
              <Icon v-if="isUsed(option.id)" name="check" size="sm" />
              <small v-else-if="!group.signedOut && problemOf(option.id)">{{ problemOf(option.id) }}</small>
            </div>
          </div>
        </div>
        <div v-else class="none" role="status">{{ t('projectDetails.roleModels.noMatch') }}</div>
      </Menu>
    </Transition>
  </Teleport>
</template>

<style scoped>
.add {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 44px;
  padding: 0 var(--space-4);
  border: 0;
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  font-weight: var(--weight-option-label);
  text-align: left;
  cursor: pointer;
}
.add:hover,
.add.is-open { background: var(--color-hover); color: var(--color-text); }
.add:focus-visible { outline: none; box-shadow: inset var(--p-focus-ring); }
.role-model-menu { width: 288px; z-index: var(--z-modal-dropdown); }
.list { max-height: 300px; overflow: hidden auto; }
.provider {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--menu-item-padding-inline) 3px;
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-muted);
}
.option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--menu-item-padding-block) var(--menu-item-padding-inline);
  border-radius: var(--radius-menu-item);
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
  line-height: var(--leading-tight);
  cursor: pointer;
}
.option.is-active { background: var(--color-hover); }
.option.is-off { color: var(--color-text-muted); }
.option.is-used { color: var(--color-text-faint); cursor: default; }
.option :deep(svg) { flex: none; }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
small { flex: none; font-size: var(--text-xs); font-weight: var(--weight-regular); color: var(--color-text-muted); }
.none { padding: var(--space-2) var(--menu-item-padding-inline); font-size: var(--text-sm); color: var(--color-text-muted); }
</style>
