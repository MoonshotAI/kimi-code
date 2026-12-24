<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem, Tooltip } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

const props = defineProps<{ readOnly: boolean; collapsed?: boolean }>();
const emit = defineEmits<{ 'update:readOnly': [readOnly: boolean] }>();
const { t } = useI18n();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleMenu, onMenuKeydown, restoreFocus, close } = useAnchoredMenu(menuRef);

const options: readonly { readOnly: boolean; icon: IconName; label: string; hint: string }[] = [
  { readOnly: false, icon: 'pencil', label: 'composer.threadCanEdit', hint: 'composer.threadCanEditHint' },
  { readOnly: true, icon: 'eye', label: 'composer.threadReadOnly', hint: 'composer.threadReadOnlyHint' },
];
const current = computed(() => options.find((option) => option.readOnly === props.readOnly)!);

function choose(readOnly: boolean): void {
  close();
  restoreFocus();
  if (readOnly !== props.readOnly) emit('update:readOnly', readOnly);
}

defineExpose({ open, close });
</script>

<template>
  <Tooltip :text="collapsed && !open ? t(current.label) : null">
    <button
      type="button"
      class="thread-access"
      :class="{ open }"
      :aria-label="t(current.label)"
      aria-haspopup="menu"
      :aria-expanded="open"
      data-testid="thread-access"
      @mousedown.prevent
      @click.stop="toggleMenu"
    >
      <Icon :name="current.icon" size="md" />
      <span v-if="!collapsed">{{ t(current.label) }}</span>
    </button>
  </Tooltip>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu v-if="open" ref="menuRef" class="ui-menu-floating" :style="menuStyle" @click.stop @keydown="onMenuKeydown">
        <MenuItem
          v-for="option in options"
          :key="option.label"
          class="thread-access-option"
          role="menuitemradio"
          :aria-checked="option.readOnly === readOnly"
          :active="option.readOnly === readOnly"
          @click="choose(option.readOnly)"
        >
          <Icon :name="option.icon" size="md" />
          <span class="thread-access-text">
            <span>{{ t(option.label) }}</span>
            <span class="thread-access-hint">{{ t(option.hint) }}</span>
          </span>
          <Icon v-if="option.readOnly === readOnly" class="thread-access-check" name="check" size="sm" />
        </MenuItem>
      </Menu>
    </Transition>
  </Teleport>
</template>

<style scoped>
.thread-access {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--composer-control-size);
  padding: 0 var(--space-3) 0 var(--space-2);
  border: none;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  white-space: nowrap;
  cursor: pointer;
}
.thread-access:hover {
  background: var(--color-hover);
}
.thread-access.open {
  background: var(--color-accent-soft);
}
.thread-access:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.thread-access-option {
  align-items: flex-start;
}
.thread-access-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.thread-access-hint {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.thread-access-check {
  color: var(--color-accent);
}
</style>
