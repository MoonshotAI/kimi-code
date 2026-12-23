<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem, MenuSearch, menuNavigationIndex } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { splitHighlightParts } from './highlightMatch';
import './pluginsMenu.css';

export interface PluginsScopeProject {
  id: string;
  name: string;
}

const props = defineProps<{
  projects: readonly PluginsScopeProject[];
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
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef, submenuRef);

const submenuOpen = ref(false);
const submenuLeft = ref(0);
const submenuTop = ref(0);
const query = ref('');

const selectedProjectName = computed(() =>
  props.modelValue === null ? undefined : props.projects.find((project) => project.id === props.modelValue)?.name,
);
const selectedLabel = computed(() => selectedProjectName.value ?? t('plugins.scopeGlobal'));
const showSearch = computed(() => props.projects.length > 8);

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
  submenuTop.value = Math.max(8, Math.min(rect.top - 4, window.innerHeight - subEl.offsetHeight - 8));
  if (showSearch.value) searchRef.value?.focus();
}

function focusProjectItem(delta: number): void {
  const items = [...(submenuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item') ?? [])];
  if (items.length === 0) return;
  (delta > 0 ? items[0] : items[items.length - 1])?.focus();
}

async function toggleMenu(event: MouseEvent): Promise<void> {
  await toggleAnchored(event, 'right');
  if (open.value && event.detail === 0) {
    await nextTick();
    menuRef.value?.el?.querySelector<HTMLElement>('.ui-menu-item')?.focus();
  }
}

function moveMenuFocus(event: KeyboardEvent, container: HTMLElement | null | undefined): void {
  const items = [...(container?.querySelectorAll<HTMLElement>('.ui-menu-item') ?? [])];
  const next = menuNavigationIndex(event.key, event.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

function focusProjectTrigger(): void {
  projectItemRef.value?.querySelector<HTMLElement>('button')?.focus();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (submenuRef.value?.el?.contains(event.target as Node) === true) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (submenuOpen.value) submenuOpen.value = false;
    else close();
    return;
  }
  if (event.key === 'ArrowRight' && document.activeElement === projectItemRef.value?.querySelector('button')) {
    event.preventDefault();
    void openSubmenu();
    return;
  }
  moveMenuFocus(event, menuRef.value?.el);
}

function onSubmenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'ArrowLeft') {
    event.preventDefault();
    event.stopPropagation();
    submenuOpen.value = false;
    focusProjectTrigger();
    return;
  }
  moveMenuFocus(event, submenuRef.value?.el);
}
</script>

<template>
  <div class="ext-scope" @keydown="onMenuKeydown">
    <button
      type="button"
      class="ext-scope__trigger"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-label="selectedLabel"
      @click="toggleMenu"
    >
      <span class="ext-scope__label">{{ selectedLabel }}</span>
      <Icon name="chevron-down" size="sm" />
    </button>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating ext-menu ext-scope__menu"
        :style="menuStyle"
        @click.stop
      >
        <MenuItem :selected="modelValue === null" @click="choose(null)">
          <span class="ext-scope__row">
            <span>{{ t('plugins.scopeGlobal') }}</span>
          </span>
        </MenuItem>
        <div
          v-if="projects.length > 0"
          ref="projectItemRef"
          @mouseenter="openSubmenu"
        >
          <MenuItem
            has-popup="menu"
            :active="submenuOpen"
            :expanded="submenuOpen"
            @click="openSubmenu"
          >
            <span class="ext-scope__row">
              <span>{{ t('plugins.scopeProject') }}</span>
              <span class="ext-scope__project-trailing">
                <span v-if="selectedProjectName" class="ext-scope__meta">{{ selectedProjectName }}</span>
                <Icon class="ext-scope__chevron" name="chevron-right" size="sm" />
              </span>
            </span>
          </MenuItem>
        </div>
      </Menu>
    </Transition>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open && submenuOpen"
        ref="submenuRef"
        class="ui-menu-floating ext-menu ext-scope__submenu"
        :style="{ left: `${submenuLeft}px`, top: `${submenuTop}px` }"
        role="dialog"
        @click.stop
        @keydown="onSubmenuKeydown"
      >
        <MenuSearch
          v-if="showSearch"
          ref="searchRef"
          v-model="query"
          class="ext-scope__search"
          :placeholder="t('plugins.searchProjects')"
          @keydown.stop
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
                <Icon name="folder-closed" size="sm" />
                <span class="ext-scope__project-name">
                  <template v-for="(part, index) in splitHighlightParts(project.name, query)" :key="index">
                    <span v-if="part.match" class="ext-scope__match">{{ part.text }}</span>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </span>
              </span>
            </span>
          </MenuItem>
          <p v-if="filteredProjects.length === 0" class="ext-scope__empty">
            {{ t('plugins.noMatchingProjects') }}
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
  background: var(--color-selected);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  cursor: pointer;
}

.ext-scope__trigger:hover {
  background: var(--color-selected-hover);
}

.ext-scope__trigger :deep(svg) {
  color: var(--color-text-faint);
}

.ext-scope__label {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-scope__menu {
  width: 200px;
}

.ext-scope__project-trailing {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.ext-scope__meta {
  max-width: 108px;
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-scope__menu :deep(.ui-menu-item.is-selected),
.ext-scope__submenu :deep(.ui-menu-item.is-selected) {
  background: transparent;
}

.ext-scope__menu :deep(.ui-menu-item.is-selected:hover),
.ext-scope__submenu :deep(.ui-menu-item.is-selected:hover) {
  background: var(--color-hover);
}

.ext-scope__menu :deep(button.ui-menu-item .ext-scope__chevron) {
  color: var(--color-text-faint);
}

.ext-scope__submenu {
  position: fixed;
  z-index: 1000;
  width: 240px;
}

.ext-scope__submenu :deep(.ext-scope__search) {
  position: relative;
  gap: 6px;
  margin-bottom: 4px;
  padding: 8px 8px 12px;
}

.ext-scope__submenu :deep(.ext-scope__search::after) {
  content: '';
  position: absolute;
  right: 12px;
  bottom: 0;
  left: 12px;
  height: var(--p-hairline);
  background: var(--color-line);
}

.ext-scope__submenu :deep(.ext-scope__search .ui-menu-search__input) {
  font-size: var(--text-base);
  line-height: 20px;
}

.ext-scope__projects {
  max-height: 304px;
  overflow-y: auto;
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

.ext-scope__match {
  color: var(--color-link);
}

.ext-scope__empty {
  margin: 0;
  padding: var(--space-3);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  text-align: center;
}
</style>
