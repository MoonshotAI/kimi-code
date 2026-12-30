<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useHostProfile } from '../../core/composables';
import { Icon, StatusDot } from '../../ui';
import type { MobileTabKey } from './mobileRoute';

export type { MobileTabKey };

const props = withDefaults(
  defineProps<{
    modelValue: MobileTabKey;
    vertical?: boolean;
    /** What is new in Tower Projects, read out with the tab; empty when nothing is. */
    towerNews?: string;
  }>(),
  { vertical: false, towerNews: '' },
);

const emit = defineEmits<{
  'update:modelValue': [tab: MobileTabKey];
}>();

const { t } = useI18n();
const { towerProjectsAvailable } = useHostProfile();

const items = computed<{ key: MobileTabKey; icon: string; label: string; news?: string }[]>(() => [
  { key: 'sessions', icon: 'message', label: t('mobile.tabSessions') },
  ...(towerProjectsAvailable.value
    ? [{
        key: 'tower' as const,
        icon: props.modelValue === 'tower' ? 'tower-project-selected' : 'tower-project',
        label: t('mobile.tabTower'),
        news: props.towerNews,
      }]
    : []),
  { key: 'projects', icon: 'folder-closed', label: t('mobile.tabProjects') },
  { key: 'devices', icon: 'device-desktop', label: t('mobile.tabDevices') },
]);
</script>

<template>
  <nav class="mtb" :class="{ 'mtb--vertical': vertical }" :aria-label="t('mobile.sheetLabel')">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="mtb-btn"
      :class="{ on: modelValue === item.key }"
      :aria-current="modelValue === item.key ? 'page' : undefined"
      @click="emit('update:modelValue', item.key)"
    >
      <span class="mtb-ic">
        <Icon :name="item.icon" size="md" />
        <span v-if="item.news" class="mtb-dot" role="img" :aria-label="item.news"><StatusDot status="unread" size="sm" /></span>
      </span>
      <span class="mtb-label">{{ item.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.mtb {
  display: flex;
  align-items: stretch;
  justify-content: space-around;
  width: 100%;
  height: 56px;
  background: var(--color-bg);
  border-top: var(--p-hairline) solid var(--color-line);
  box-sizing: content-box;
  padding-bottom: var(--safe-bottom, 0px);
}
.mtb-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 4px 0 2px;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  cursor: pointer;
}
.mtb-btn:active {
  opacity: 0.7;
}
.mtb-ic {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 26px;
}
.mtb-dot {
  position: absolute;
  top: 1px;
  right: 0;
  display: flex;
}
.mtb-label {
  font-size: 11px;
  line-height: 1;
  font-weight: var(--weight-medium);
}
.mtb-btn.on {
  color: var(--color-accent);
}

.mtb--vertical {
  flex-direction: column;
  justify-content: flex-start;
  gap: var(--space-1);
  height: auto;
  border-top: none;
  padding-bottom: 0;
  background: transparent;
}
.mtb--vertical .mtb-btn {
  flex: none;
  width: 54px;
  min-height: 56px;
  margin: 0 auto;
  padding: var(--space-1-5) 0;
  gap: 4px;
  border-radius: var(--radius-lg);
}
.mtb--vertical .mtb-btn.on {
  background: var(--color-accent-soft);
}
</style>
