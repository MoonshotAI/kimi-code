<script setup lang="ts">
import { computed, inject, nextTick, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Spinner, Tooltip } from '../../ui';
import type { AppSessionMcpServer } from '../../core/api';
import { PinScrollKey } from '../../core/contracts';
import { useHistoryState } from './historyState';
import { useSteppedCount } from './useSteppedCount';

type RowTone = 'ok' | 'pending' | 'warn';

interface ServerRow {
  readonly name: string;
  readonly status: AppSessionMcpServer['status'];
  readonly tone: RowTone;
  readonly detail: string;
  readonly error?: string;
}

const props = defineProps<{
  servers: readonly AppSessionMcpServer[];
}>();

const { t } = useI18n();

const open = useHistoryState('mcp-prelude:open', false);
const bodyId = useId();
const headEl = ref<HTMLElement | null>(null);
const pinScroll = inject(PinScrollKey, () => {});

const visible = computed(() =>
  props.servers.filter((server) => server.status !== 'disabled' && server.status !== 'removed'),
);
const connectedCount = computed(() => visible.value.filter((server) => server.status === 'connected').length);

const { shown, falling } = useSteppedCount(
  () => connectedCount.value,
  () => visible.value.length > 0,
);

const rows = computed<ServerRow[]>(() =>
  visible.value.map((server) => {
    if (server.status === 'connected') {
      return {
        name: server.name,
        status: server.status,
        tone: 'ok',
        detail: t('conversation.mcp.tools', { n: server.toolCount }, server.toolCount),
      };
    }
    if (server.status === 'pending') {
      return { name: server.name, status: server.status, tone: 'pending', detail: t('conversation.mcp.pending') };
    }
    return {
      name: server.name,
      status: server.status,
      tone: 'warn',
      detail: server.status === 'needs-auth' ? t('conversation.mcp.needsAuth') : t('conversation.mcp.failed'),
      error: server.error === undefined || server.error.length === 0 ? undefined : server.error,
    };
  }),
);

function toggle(): void {
  open.value = !open.value;
  const el = headEl.value;
  if (el) void nextTick(() => pinScroll(el));
}

function hideLeavingNumber(el: Element): void {
  el.setAttribute('aria-hidden', 'true');
}
</script>

<template>
  <div v-if="rows.length > 0" class="mcp-prelude" :class="{ open }" data-session-mcp-prelude>
    <button ref="headEl" type="button" class="mp-head" :aria-expanded="open" :aria-controls="bodyId" @click="toggle">
      <span class="mp-ic" aria-hidden="true"><Icon name="mcp" size="sm" /></span>
      <i18n-t keypath="conversation.mcp.connected" :plural="shown" tag="span" class="mp-label">
        <template #n>
          <span class="mp-num" :class="{ 'mp-num--falling': falling }">
            <Transition name="mp-roll" @before-leave="hideLeavingNumber">
              <span :key="shown" class="mp-num-value">{{ shown }}</span>
            </Transition>
          </span>
        </template>
      </i18n-t>
      <Icon class="mp-car" name="chevron-right" size="sm" />
    </button>
    <div :id="bodyId" class="mp-body" :inert="!open">
      <div class="mp-inner">
        <ul class="mp-list">
          <li
            v-for="row in rows"
            :key="row.name"
            class="mp-row"
            :class="`mp-row--${row.tone}`"
            :data-mcp-server="row.name"
            :data-mcp-status="row.status"
          >
            <span class="mp-name">
              <span class="mp-mark" aria-hidden="true">
                <Spinner v-if="row.tone === 'pending'" class="mp-spinner" size="xs" />
                <span v-else class="mp-dot" />
              </span>
              <span class="mp-name-text">{{ row.name }}</span>
            </span>
            <span class="mp-detail">
              <Tooltip v-if="row.error" :text="row.error" placement="bottom" arrow>
                <span class="mp-flag mp-flag--tip" tabindex="0" :aria-description="row.error">{{ row.detail }}</span>
              </Tooltip>
              <span v-else-if="row.tone === 'warn'" class="mp-flag">{{ row.detail }}</span>
              <template v-else>{{ row.detail }}</template>
            </span>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mcp-prelude {
  --mp-gutter: 20px;
  margin-bottom: var(--space-3);
  font-family: var(--font-ui);
}

.mp-head {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  max-width: 100%;
  min-height: var(--mp-gutter);
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--mp-gutter);
  text-align: left;
  cursor: pointer;
  user-select: none;
  transition: color var(--duration-base) var(--ease-out);
}
.mp-head:hover {
  color: var(--color-text);
}
.mp-head:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.mp-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--mp-gutter);
  height: var(--mp-gutter);
  color: var(--color-text-faint);
}
.mp-ic :deep(.kw-icon) {
  width: 18px;
  height: 18px;
}

.mp-label {
  display: inline-flex;
  white-space: pre;
}

.mp-num {
  display: inline-grid;
  height: var(--mp-gutter);
  overflow: hidden;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.mp-num-value {
  grid-area: 1 / 1;
}
.mp-roll-enter-active,
.mp-roll-leave-active {
  transition:
    transform var(--duration-slow) var(--ease-out),
    opacity var(--duration-slow) var(--ease-out);
}
.mp-roll-enter-from {
  transform: translateY(100%);
  opacity: 0;
}
.mp-roll-leave-to {
  transform: translateY(-100%);
  opacity: 0;
}
.mp-num--falling .mp-roll-enter-from {
  transform: translateY(-100%);
}
.mp-num--falling .mp-roll-leave-to {
  transform: translateY(100%);
}

.mp-car {
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.mcp-prelude.open .mp-car {
  transform: rotate(90deg);
}

.mp-body {
  display: grid;
  grid-template-rows: minmax(0, 0fr);
  transition: grid-template-rows var(--duration-base) var(--ease-out);
}
.mcp-prelude.open .mp-body {
  grid-template-rows: minmax(0, 1fr);
}
.mp-inner {
  position: relative;
  min-height: 0;
  overflow: hidden;
  padding-left: calc(var(--mp-gutter) + var(--space-2));
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
}
.mcp-prelude.open .mp-inner {
  opacity: 1;
}
.mp-inner::before {
  content: '';
  position: absolute;
  top: 4px;
  bottom: 0;
  left: calc(var(--mp-gutter) / 2);
  width: var(--p-hairline);
  background-image: repeating-linear-gradient(to bottom, var(--color-line) 0 2px, transparent 2px 4px);
}

.mp-list {
  display: grid;
  grid-template-columns: fit-content(45%) minmax(0, 1fr);
  gap: var(--space-1) 20px;
  margin: 0;
  padding: 6px 0 0;
  list-style: none;
  font-size: var(--text-sm);
  line-height: 20px;
}
.mp-row {
  position: relative;
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
}

.mp-name {
  display: flex;
  align-items: center;
  align-self: start;
  gap: var(--space-2);
  min-width: 0;
  color: var(--color-text-muted);
}
.mp-row--pending .mp-name {
  color: var(--color-text-faint);
}
.mp-name-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mp-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 12px;
  height: 12px;
}
.mp-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--color-success);
}
.mp-row--warn .mp-dot {
  background: var(--color-warning);
}
.mp-mark .mp-spinner {
  width: 12px;
  height: 12px;
}

.mp-detail {
  min-width: 0;
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
}
.mp-flag {
  color: var(--color-warning);
}
.mp-flag--tip {
  border-radius: var(--radius-xs);
  cursor: default;
}
.mp-flag--tip::after {
  content: '';
  position: absolute;
  inset: 0;
}
.mp-flag--tip:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

@media (prefers-reduced-motion: reduce) {
  .mp-head,
  .mp-car,
  .mp-body,
  .mp-inner,
  .mp-roll-enter-active,
  .mp-roll-leave-active {
    transition: none;
  }
}
</style>
