<script setup lang="ts">
import { computed, inject, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, StatusDot, Tooltip } from '../../../ui';
import { track } from '../../../client/contracts';
import { PinScrollKey } from '../../../core/contracts';
import { useToolMotionPaused, useToolRowHoverIntent } from './useToolRowHoverIntent';
import { RecoveredToolKey } from './toolStatusContext';
import './toolPanel.css';

const props = withDefaults(
  defineProps<{
    status: 'running' | 'ok' | 'error' | 'suspended' | 'cancelled';
    open?: boolean;
    expandable?: boolean;
    soft?: boolean;
    hideStatus?: boolean;
  }>(),
  { open: false, expandable: false, soft: false, hideStatus: false },
);

const emit = defineEmits<{ toggle: [] }>();

const { t } = useI18n();

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);

const { hoverIntent, hoverSkip, onPointerEnter, onPointerLeave } = useToolRowHoverIntent(
  headEl,
  () => props.expandable && !props.open,
);
const motionPaused = useToolMotionPaused(headEl, () => props.status === 'running');
const recoveredTool = inject(RecoveredToolKey, undefined);
const softState = computed(() => props.soft || (props.status === 'error' && recoveredTool?.() === true));

function toggle(): void {
  if (!props.expandable) return;
  const opening = !props.open;
  track('ui_element_toggled', { element: 'tool_call', expanded: opening, sample_rate: 1 });
  emit('toggle');
  const el = headEl.value;
  if (el) nextTick(() => pinScroll(el));
}

const chevronLabel = computed(() =>
  props.open ? t('tools.disclosure.collapse') : t('tools.disclosure.expand'),
);
</script>

<template>
  <div
    class="tool-line"
    :class="{
      open,
      expandable,
      soft: softState,
      err: status === 'error' && !softState,
      'is-running': status === 'running',
    }"
    :data-motion-paused="motionPaused ? '' : undefined"
    :data-hover-intent="hoverIntent ? '' : undefined"
    :data-hover-skip="hoverSkip ? '' : undefined"
  >
    <div
      ref="headEl"
      class="tl-head"
      :class="{ clickable: expandable }"
      @click="toggle"
      @pointerenter="onPointerEnter"
      @pointerleave="onPointerLeave"
    >
      <span class="tl-slot">
        <span class="tl-ic" aria-hidden="true"><slot name="leading" /></span>
        <Tooltip v-if="expandable" :text="chevronLabel">
          <button
            class="tl-car"
            type="button"
            :aria-expanded="open"
            :aria-label="chevronLabel"
            @click.stop="toggle"
          >
            <Icon class="tl-car-ic" name="chevron-right" size="sm" aria-hidden="true" />
          </button>
        </Tooltip>
      </span>
      <span class="tl-main">
        <span class="tl-lead">
          <slot />
          <slot name="status" :status="status">
            <template v-if="!hideStatus">
              <Tooltip v-if="status === 'error' && !softState" :text="t('tools.agent.status.error')">
                <span class="tl-status error tl-status-err" role="status" :aria-label="t('tools.agent.status.error')">
                  <Icon name="close" size="sm" aria-hidden="true" />
                </span>
              </Tooltip>
              <span
                v-else-if="status === 'cancelled'"
                class="tl-status cancelled tl-status-dim"
                role="status"
                :aria-label="t('tools.agent.status.cancelled')"
              >· {{ t('tools.agent.status.cancelled') }}</span>
            </template>
          </slot>
          <span
            v-if="status === 'running'"
            class="tl-status-live"
            role="status"
            :aria-label="t('tools.agent.status.running')"
          />
        </span>
        <span class="tl-tail">
          <slot name="trailing" />
          <span
            v-if="status === 'suspended'"
            class="tl-status suspended"
            role="status"
            :aria-label="t('tools.swarm.phaseSuspended')"
          >
            <StatusDot status="suspended" />
          </span>
        </span>
      </span>
    </div>
    <div v-if="expandable" class="tl-body" :class="{ open }" :inert="!open">
      <div class="tl-body-inner">
        <div class="tl-body-content">
          <slot name="body" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tool-line {
  --tl-gutter: 20px;
  --tl-gap: var(--space-2);
  --tl-indent: calc(var(--tl-gutter) + var(--tl-gap));
  transition: margin-top var(--duration-base) var(--ease-out);
}
@media (prefers-reduced-motion: reduce) {
  .tool-line {
    transition: none;
  }
}

.tl-head {
  display: flex;
  align-items: center;
  gap: var(--tl-gap);
  width: 100%;
  height: var(--tool-row-line-height);
  min-height: var(--tool-row-line-height);
  font-family: var(--font-ui);
  font-size: var(--tool-row-font-size);
  line-height: var(--tool-row-line-height);
  text-align: left;
  overflow: hidden;
  color: var(--color-text-faint);
  transition: color var(--duration-base) var(--ease-out);
}
.tl-head.clickable {
  cursor: pointer;
  user-select: none;
}
.tl-head.clickable:hover {
  color: var(--color-text-muted);
}

.tl-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--tl-gutter);
  height: var(--tl-gutter);
  color: inherit;
}

.tl-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: inherit;
  transition: opacity 140ms cubic-bezier(0.4, 0, 1, 1), scale 140ms cubic-bezier(0.4, 0, 1, 1), filter 140ms cubic-bezier(0.4, 0, 1, 1);
}
.tl-ic :deep(.kw-icon) {
  width: var(--tool-row-icon-size);
  height: var(--tool-row-icon-size);
}

.tl-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--tl-gap);
}

.tl-lead {
  display: flex;
  flex: 1 1 8em;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  overflow: hidden;
}

.tl-tail {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  margin-inline-start: auto;
}
.tl-tail:empty {
  display: none;
}
.tl-status {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.tl-status-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.tl-status.error {
  color: var(--color-danger);
}
.tl-status.cancelled {
  color: var(--color-text-faint);
}

.tl-car {
  position: absolute;
  inset: 0;
  margin: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  cursor: pointer;
  flex: none;
  opacity: 0;
  scale: 0.65;
  filter: blur(2px);
  transition: opacity 140ms cubic-bezier(0.4, 0, 1, 1), scale 140ms cubic-bezier(0.4, 0, 1, 1), filter 140ms cubic-bezier(0.4, 0, 1, 1);
}
.tl-car:hover {
  color: var(--color-text-muted);
}
.tl-car:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
  opacity: 1;
  scale: 1;
  filter: none;
  transition: none;
}
.tl-slot:has(.tl-car:focus-visible) .tl-ic {
  opacity: 0;
  transition: none;
}
.tool-line.open .tl-car,
.tool-line[data-hover-intent] .tl-car {
  opacity: 1;
  scale: 1;
  filter: blur(0);
  transition: opacity 180ms cubic-bezier(0.25, 0.1, 0, 1), scale 180ms cubic-bezier(0.25, 0.1, 0, 1), filter 180ms cubic-bezier(0.25, 0.1, 0, 1);
}
.tool-line[data-hover-skip] .tl-car {
  transition-duration: 140ms;
}
.tool-line.open .tl-ic,
.tool-line[data-hover-intent] .tl-ic {
  opacity: 0;
  scale: 0.65;
  filter: blur(2px);
}
.tl-car-ic {
  width: 12px;
  height: 12px;
  transition: transform var(--duration-base) var(--ease-out);
}
.tool-line.open .tl-car-ic {
  transform: rotate(90deg);
}
@media (hover: none), (pointer: coarse) {
  .tool-line.expandable .tl-car {
    scale: 1;
    filter: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .tl-ic,
  .tl-car,
  .tl-car-ic {
    scale: 1;
    filter: none;
    transition-property: opacity;
  }
}

.tl-body {
  display: grid;
  grid-template-rows: minmax(0, 0fr);
  overflow: hidden;
  transition: grid-template-rows var(--duration-base) var(--ease-in-out);
}
.tool-line.is-running .tl-body {
  transition: none;
}
.tl-body.open {
  grid-template-rows: minmax(0, 1fr);
}
.tl-body-inner {
  position: relative;
  min-height: 0;
  overflow: hidden;
  padding-left: var(--tl-indent);
}
.tl-body-inner::before {
  content: '';
  position: absolute;
  top: 6px;
  bottom: 4px;
  left: calc((var(--tl-gutter) - var(--p-hairline)) / 2);
  width: var(--p-hairline);
  background: var(--color-line);
}
.tl-body-content {
  padding-top: var(--tool-panel-top-gap);
  padding-bottom: 0;
}

.tl-lead :slotted(.tl-name) {
  font-weight: var(--weight-regular);
  color: inherit;
  flex: none;
}
.tl-lead :slotted(.tl-dim) {
  color: inherit;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-lead :slotted(.tl-faint) {
  color: var(--color-text-quaternary);
  font-size: inherit;
  line-height: inherit;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-lead :slotted(.tl-mono) {
  color: inherit;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-lead :deep(.tl-file) {
  font-weight: var(--weight-regular);
  color: inherit;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  padding: 1px 4px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 16px;
  cursor: pointer;
}
.tl-lead :deep(.tl-file):hover {
  color: var(--color-text-muted);
  background: var(--color-fill-2);
  text-decoration: none;
}
.tl-lead :deep(.tl-file):focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.tl-lead :slotted(.tl-add) {
  color: var(--color-diff-add-fg);
  flex: none;
}
.tl-lead :slotted(.tl-del) {
  color: var(--color-diff-del-fg);
  flex: none;
}
.tl-lead :slotted(.tl-chip) {
  color: var(--color-text-faint);
  flex: none;
  white-space: nowrap;
}
.tl-tail :slotted(.tl-pill) {
  font-size: var(--text-xs);
  line-height: 1.5;
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  flex: none;
  white-space: nowrap;
}
.tl-tail :slotted(.tl-chip) {
  color: var(--color-text-faint);
  font-size: inherit;
  flex: none;
  white-space: nowrap;
}
.tl-tail :slotted(.tl-add) {
  color: var(--color-diff-add-fg);
  font-size: var(--text-xs);
  flex: none;
}
.tl-tail :slotted(.tl-del) {
  color: var(--color-diff-del-fg);
  font-size: var(--text-xs);
  flex: none;
}
</style>
