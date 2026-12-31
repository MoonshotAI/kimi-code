<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem, SearchField as BaseSearchField } from '../../ui';
import type { IconName } from '../../ui/icons/icons';
import type { SearchSuggestion } from '../../client/composables';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ItemIcon from './ItemIcon.vue';
import { splitSearchMatches } from '../../lib/highlightMatch';
import './pluginsMenu.css';

const props = withDefaults(defineProps<{
  modelValue: string;
  placeholder?: string;
  suggestions?: readonly SearchSuggestion[];
  hasMore?: boolean;
  autoSelectFirst?: boolean;
}>(), {
  placeholder: '',
  suggestions: () => [],
  hasMore: false,
  autoSelectFirst: false,
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  submit: [];
  select: [key: string];
  clear: [];
}>();

const { t } = useI18n();
const rootRef = ref<HTMLElement | null>(null);
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const activeIndex = ref(-1);
const focused = ref(false);
const { open, menuStyle, place, close } = useAnchoredMenu(menuRef);

const hasQuery = computed(() => props.modelValue.trim() !== '');
const hasSuggestions = computed(() => props.suggestions.length > 0);
const showMenu = computed(() => open.value && hasQuery.value);

watch(
  () => [props.modelValue, props.suggestions] as const,
  () => {
    activeIndex.value = props.autoSelectFirst && hasSuggestions.value ? 0 : -1;
    if (focused.value && hasQuery.value) void openMenu();
    else close();
  },
);

async function openMenu(): Promise<void> {
  const el = rootRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  await place(rect.left, rect.bottom + 4, { flipAboveGap: rect.height + 8 });
  menuStyle.value = { ...menuStyle.value, width: `${Math.round(rect.width)}px` };
}

function onUpdate(value: string): void {
  focused.value = true;
  emit('update:modelValue', value);
  if (value === '') emit('clear');
}

function onFocus(): void {
  focused.value = true;
  if (!hasQuery.value) return;
  activeIndex.value = props.autoSelectFirst && hasSuggestions.value ? 0 : -1;
  void openMenu();
}

function onBlur(): void {
  focused.value = false;
  close();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!showMenu.value || !hasSuggestions.value) return;
    event.preventDefault();
    const count = props.suggestions.length + (props.hasMore ? 1 : 0);
    activeIndex.value = event.key === 'ArrowDown'
      ? (activeIndex.value + 1) % count
      : (activeIndex.value - 1 + count) % count;
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    const picked = showMenu.value && activeIndex.value >= 0 ? props.suggestions[activeIndex.value] : undefined;
    close();
    if (picked !== undefined) emit('select', picked.key);
    else emit('submit');
    return;
  }
  if (event.key === 'Escape' && showMenu.value) {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

function chooseSuggestion(key: string): void {
  close();
  emit('select', key);
}

function submitAll(): void {
  close();
  emit('submit');
}

watch(showMenu, async (visible) => {
  if (!visible) return;
  await nextTick();
  const el = rootRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  menuStyle.value = { ...menuStyle.value, width: `${Math.round(rect.width)}px` };
});
</script>

<template>
  <div ref="rootRef" class="ext-search-root">
    <BaseSearchField
      class="ext-search"
      :model-value="modelValue"
      :placeholder="placeholder"
      @update:model-value="onUpdate"
      @focus="onFocus"
      @blur="onBlur"
      @keydown="onKeydown"
      @clear="close"
    />

    <Transition name="ui-menu-pop">
      <Menu
        v-if="showMenu"
        ref="menuRef"
        class="ui-menu-floating ext-menu ext-search__menu"
        :style="menuStyle"
        role="listbox"
        @mousedown.prevent
      >
        <template v-if="hasSuggestions">
          <button
            v-for="(item, index) in suggestions"
            :key="item.key"
            type="button"
            class="ext-search__suggestion"
            :class="{ 'is-active': activeIndex === index }"
            role="option"
            :aria-selected="activeIndex === index"
            @mouseenter="activeIndex = index"
            @click="chooseSuggestion(item.key)"
          >
            <ItemIcon
              :src="item.iconUrl"
              :icon="item.icon"
              size="xs"
              class="ext-search__suggestion-icon"
            />
            <span class="ext-search__suggestion-text">
              <span class="ext-search__suggestion-title">
                <template v-for="(part, i) in splitSearchMatches(item.title, modelValue)" :key="i">
                  <span v-if="part.match" class="ext-search__match">{{ part.text }}</span>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
              <span class="ext-search__suggestion-subtitle">{{ item.subtitle }}</span>
            </span>
            <span
              v-if="item.installed"
              class="ext-search__suggestion-check"
              role="img"
              :aria-label="t('plugins.installedBadge')"
            >
              <Icon name="check" size="sm" />
            </span>
          </button>
          <template v-if="hasMore">
            <MenuItem separator />
            <MenuItem
              class="ext-search__all"
              :active="activeIndex === suggestions.length"
              @mouseenter="activeIndex = suggestions.length"
              @click="submitAll"
            >
              <span class="ext-search__all-icon"><Icon name="search" size="sm" /></span>
              {{ t('plugins.viewAllResults') }}
            </MenuItem>
          </template>
        </template>
        <p v-else class="ext-search__empty">{{ t('plugins.noRelatedResults') }}</p>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped>
.ext-search-root {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}

.ext-search__menu {
  min-width: 0;
  max-height: 320px;
  overflow-y: auto;
}

.ext-search__suggestion {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: var(--radius-menu-item);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
}

.ext-search__suggestion:hover,
.ext-search__suggestion.is-active {
  background: var(--color-hover);
}

.ext-search__suggestion-icon {
  flex: none;
}

.ext-search__all {
  gap: 8px;
  padding-inline: 8px;
}

.ext-search__all-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
}

.ext-search__suggestion-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.ext-search__suggestion-check {
  display: inline-flex;
  align-items: center;
  align-self: center;
  flex: none;
  color: var(--color-success);
}

.ext-search__suggestion-check :deep(svg) {
  width: 16px;
  height: 16px;
}

.ext-search__empty {
  margin: 0;
  padding: 8px;
  color: var(--color-text-faint);
  font-size: var(--text-base);
  line-height: 20px;
}

.ext-search__suggestion-title {
  overflow: hidden;
  font-size: var(--text-base);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-search__match {
  color: var(--color-link);
}

.ext-search__suggestion-subtitle {
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
