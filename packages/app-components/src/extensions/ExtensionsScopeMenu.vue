<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem, MenuSearch, menuNavigationIndex } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

export interface ExtensionsScopeProject {
  id: string;
  name: string;
}

const props = defineProps<{
  projects: readonly ExtensionsScopeProject[];
  modelValue: string | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [projectId: string | null];
}>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const submenuRef = ref<InstanceType<typeof Menu> | null>(null);
const searchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const projectItemRef = ref<HTMLElement | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);

const submenuOpen = ref(false);
const submenuLeft = ref(0);
const submenuTop = ref(0);
const query = ref('');

const selectedLabel = computed(() => {
  if (props.modelValue === null) return t('extensions.scopeGlobal');
  return props.projects.find((project) => project.id === props.modelValue)?.name ?? t('extensions.scopeGlobal');
});

const filteredProjects = computed(() => {
  const q = query.value.trim().toLocaleLowerCase();
  if (q === '') return props.projects;
  return props.projects.filter((project) => project.name.toLocaleLowerCase().includes(q));
});

watch(open, (isOpen) => {
  if (!isOpen) {
    submenuOpen.value = false;
    query.value = '';
  }
});

function choose(projectId: string | null): void {
  emit('update:modelValue', projectId);
  close();
}

async function openSubmenu(): Promise<void> {
  submenuOpen.value = true;
  await nextTick();
  const rect = projectItemRef.value?.getBoundingClientRect();
  const subEl = submenuRef.value?.el;
  if (!rect || !subEl) return;
  const width = subEl.offsetWidth || 240;
  const left = rect.left - width - 4 >= 8 ? rect.left - width - 4 : rect.right + 4;
  submenuLeft.value = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  submenuTop.value = Math.max(8, Math.min(rect.top - 6, window.innerHeight - subEl.offsetHeight - 8));
  searchRef.value?.focus();
}

function focusProjectItem(delta: number): void {
  const items = [...(submenuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item') ?? [])];
  if (items.length === 0) return;
  (delta > 0 ? items[0] : items[items.length - 1])?.focus();
}

async function toggleMenu(event: MouseEvent): Promise<void> {
  await toggleAnchored(event, 'right');
  if (open.value) {
    await nextTick();
    menuRef.value?.el?.querySelector<HTMLElement>('.ui-menu-item')?.focus();
  }
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (submenuOpen.value) submenuOpen.value = false;
    else close();
    return;
  }
  if (event.key === 'ArrowRight' && document.activeElement === projectItemRef.value) {
    event.preventDefault();
    void openSubmenu();
    return;
  }
  const items = [...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item') ?? [])];
  const next = menuNavigationIndex(event.key, event.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

function onSubmenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'ArrowLeft') {
    event.preventDefault();
    event.stopPropagation();
    submenuOpen.value = false;
    projectItemRef.value?.focus();
    return;
  }
  const items = [...(submenuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item') ?? [])];
  const next = menuNavigationIndex(event.key, event.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}
</script>

<template>
  <div class="ext-scope" @keydown="onMenuKeydown">
    <button
      type="button"
      class="ext-scope__trigger"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-label="t('extensions.scopeGlobal')"
      @click="toggleMenu"
    >
      <span class="ext-scope__label">{{ selectedLabel }}</span>
      <Icon name="chevron-down" size="sm" />
    </button>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating ext-scope__menu"
        :style="menuStyle"
        @click.stop
      >
        <MenuItem :selected="modelValue === null" @click="choose(null)">
          <span class="ext-scope__row">
            <span>{{ t('extensions.scopeGlobal') }}</span>
            <Icon v-if="modelValue === null" name="check" size="sm" />
          </span>
        </MenuItem>
        <div
          ref="projectItemRef"
          @mouseenter="openSubmenu"
        >
          <MenuItem
            has-popup="menu"
            :expanded="submenuOpen"
            @click="openSubmenu"
          >
            <span class="ext-scope__row">
              <span>{{ t('extensions.scopeProject') }}</span>
              <Icon name="chevron-right" size="sm" />
            </span>
          </MenuItem>
        </div>
      </Menu>
    </Transition>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open && submenuOpen"
        ref="submenuRef"
        class="ui-menu-floating ext-scope__submenu"
        :style="{ left: `${submenuLeft}px`, top: `${submenuTop}px` }"
        role="dialog"
        @click.stop
        @keydown="onSubmenuKeydown"
      >
        <MenuSearch
          ref="searchRef"
          v-model="query"
          :placeholder="t('extensions.searchProjects')"
          @navigate="focusProjectItem($event === 'ArrowDown' ? 1 : -1)"
          @escape="submenuOpen = false"
        />
        <div class="ext-scope__projects">
          <MenuItem
            v-for="project in filteredProjects"
            :key="project.id"
            :selected="project.id === modelValue"
            @click="choose(project.id)"
          >
            <span class="ext-scope__row">
              <span class="ext-scope__project">
                <Icon name="folder" size="sm" />
                <span class="ext-scope__project-name">{{ project.name }}</span>
              </span>
              <Icon v-if="project.id === modelValue" name="check" size="sm" />
            </span>
          </MenuItem>
          <p v-if="filteredProjects.length === 0" class="ext-scope__empty">
            {{ t('extensions.noMatchingProjects') }}
          </p>
        </div>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped>
.ext-scope {
  position: relative;
  flex: none;
}

.ext-scope__trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-md);
  background: var(--color-hover);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  cursor: pointer;
}

.ext-scope__trigger:hover {
  background: var(--color-selected);
}

.ext-scope__label {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-scope__menu {
  width: 180px;
}

.ext-scope__submenu {
  position: fixed;
  z-index: 1000;
  width: 240px;
  padding: 0;
}

.ext-scope__projects {
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
}

.ext-scope__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
}

.ext-scope__project {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ext-scope__project-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-scope__empty {
  margin: 0;
  padding: var(--space-3);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  text-align: center;
}
</style>
