<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, StatusDot } from '@moonshot-ai/app-ui';

defineProps<{
  deviceId: string;
  name: string;
  icon: string;
  dot: string;
  state: string;
  via: string;
  danger?: boolean;
  dimmed?: boolean;
  flash?: boolean;
  expandable?: boolean;
  menuOpen: boolean;
}>();

const emit = defineEmits<{
  lead: [];
  menu: [event: MouseEvent];
}>();

const { t } = useI18n();
</script>

<template>
  <div class="dr" :class="{ 'dr--dimmed': dimmed }" :data-device-id="deviceId" role="listitem">
    <div class="dr-main" :class="{ 'dr-main--flash': flash }">
      <slot name="editor">
        <div class="dr-lead" :class="{ 'dr-lead--expandable': expandable }" @click="emit('lead')">
          <span class="dr-icon"><Icon :name="icon" size="md" /></span>
          <span class="dr-copy">
            <span class="dr-name" :title="name">{{ name }}</span>
            <span class="dr-status" :class="{ 'dr-status--danger': danger }">
              <StatusDot :status="dot" />
              <span class="dr-state">{{ state }}</span>
              <span class="dr-via" :title="via">{{ via }}</span>
              <slot name="status" />
            </span>
          </span>
        </div>
        <slot name="action" />
        <IconButton
          class="dr-more"
          :class="{ open: menuOpen }"
          size="sm"
          :label="t('settings.devices.options')"
          :tooltip="t('settings.devices.options')"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @click.stop="emit('menu', $event)"
        >
          <Icon name="dots-horizontal" />
        </IconButton>
      </slot>
    </div>
    <slot />
  </div>
</template>

<style scoped>
.dr + .dr { border-top: var(--p-hairline) solid var(--color-line); }
.dr-main { display: flex; align-items: center; gap: var(--space-3); min-height: 56px; padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4); transition: background var(--duration-fast) var(--ease-out); }
.dr-main:hover { background: var(--color-hover); }
.dr:has(> :not(.dr-main)) > .dr-main:hover { background: transparent; }
.dr-main--flash { animation: ui-row-flash var(--duration-flash) var(--ease-out); }
.dr-lead { display: flex; flex: 1; align-items: center; gap: var(--space-3); min-width: 0; align-self: stretch; }
.dr-lead--expandable { cursor: pointer; }
.dr-icon { display: flex; flex: none; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: var(--radius-lg); background: var(--color-fill-2); color: var(--color-text-muted); }
.dr-copy { display: flex; flex: 1; flex-direction: column; justify-content: center; gap: 3px; min-width: 0; font-family: var(--font-ui); }
.dr-name { overflow: hidden; color: var(--color-text); font-size: var(--text-sm); font-weight: var(--weight-option-label); text-overflow: ellipsis; white-space: nowrap; }
.dr--dimmed .dr-name { color: var(--color-text-muted); }
.dr-status { display: flex; align-items: center; gap: var(--space-1-5); min-width: 0; color: var(--color-text-faint); font-size: var(--text-xs); }
.dr-state { flex: none; }
.dr-status--danger .dr-state { color: var(--color-danger); }
.dr-via, .dr-status :slotted(.dr-detail) { flex: 0 1 auto; overflow: hidden; min-width: 0; text-overflow: ellipsis; white-space: nowrap; }
.dr-via::before, .dr-status :slotted(.dr-detail)::before { content: '·'; margin-right: var(--space-1-5); }
.dr-more { flex: none; color: var(--color-text-faint); }
.dr-more.open { background: var(--color-hover); color: var(--color-text); }
</style>
