<script setup lang="ts">
import { computed } from 'vue';
import { Button } from '../../ui';

const props = withDefaults(
  defineProps<{
    text: string;
    reloadLabel: string;
    takeOverLabel: string;
    draftText?: string;
    takeOverTitle?: string;
    busy?: boolean;
  }>(),
  {
    draftText: '',
    takeOverTitle: undefined,
    busy: false,
  },
);

const emit = defineEmits<{
  reload: [];
  takeOver: [];
}>();

const draftLine = computed(() => props.draftText.replace(/\s+/g, ' ').trim());
</script>

<template>
  <div class="session-access-slot">
    <div class="session-access-banner" role="status">
      <div v-if="draftLine !== ''" class="session-access-banner__draft" :title="draftLine">{{ draftLine }}</div>
      <div class="session-access-banner__row">
        <span class="session-access-banner__meta">
          <span class="session-access-banner__dot" aria-hidden="true" />
          <span class="session-access-banner__text" :title="text">{{ text }}</span>
        </span>
        <span class="session-access-banner__actions">
          <button
            type="button"
            class="session-access-banner__reload"
            :disabled="busy"
            @click="emit('reload')"
          >
            {{ reloadLabel }}
          </button>
          <Button
            class="session-access-banner__takeover"
            variant="secondary"
            size="xs"
            :loading="busy"
            :disabled="busy"
            :title="takeOverTitle"
            @click="emit('takeOver')"
          >
            {{ takeOverLabel }}
          </Button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.session-access-slot {
  padding: 7px var(--dock-inline-right, 16px) 12px var(--dock-inline-left, 16px);
}
.session-access-banner {
  border: var(--p-hairline, 0.5px) solid color-mix(in srgb, var(--color-composer-line) 75%, transparent);
  border-radius: var(--radius-composer, 32px);
  corner-shape: var(--corner-shape-composer);
  background: var(--color-well);
  box-shadow: 0 2px 8px -4px rgba(0, 0, 0, 0.04);
  color: var(--color-text);
  overflow: hidden;
}
.session-access-banner__draft {
  padding: 10px 16px 2px;
  font-size: var(--text-sm, 13px);
  line-height: 20px;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.session-access-banner__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2, 8px);
  min-height: 40px;
  padding: 6px 8px 8px 14px;
}
.session-access-banner__meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
}
.session-access-banner__dot {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--color-text-faint);
}
.session-access-banner__text {
  min-width: 0;
  font-size: var(--text-xs, 12px);
  line-height: 18px;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.session-access-banner__actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--space-1, 4px);
}
.session-access-banner__reload {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 var(--space-2, 8px);
  border: 0;
  border-radius: var(--radius-md, 8px);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs, 12px);
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--duration-base) var(--ease-out), color var(--duration-base) var(--ease-out);
}
.session-access-banner__reload:hover:not(:disabled) {
  background: var(--color-hover);
  color: var(--color-text);
}
.session-access-banner__reload:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.session-access-banner__reload:disabled {
  cursor: not-allowed;
  color: var(--color-text-quaternary);
}
.session-access-banner__takeover {
  border-radius: 999px;
  padding: 0 12px;
}

@media (max-width: 640px) {
  .session-access-slot {
    padding-top: 9px;
    padding-bottom: max(24px, var(--safe-bottom));
    padding-inline: var(--dock-inline-left, max(12px, var(--safe-left))) var(--dock-inline-right, max(12px, var(--safe-right)));
  }
  .session-access-banner__row {
    flex-wrap: wrap;
  }
  .session-access-banner__actions {
    margin-left: auto;
  }
}

@media (max-width: 640px), (hover: none) {
  .session-access-banner__reload,
  .session-access-banner__takeover {
    height: 32px;
  }
}
</style>
