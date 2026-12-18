<script setup lang="ts">
import { computed, reactive } from 'vue';
import { Button, Icon } from '@moonshot-ai/app-ui';
import {
  useUiPlugins,
  type PluginSessionCardActionItem,
  type PluginSessionCardTone,
  type UiPluginSessionCardEntry,
} from '@moonshot-ai/app-client/plugins';

const STORAGE_PREFIX = 'kimi.pluginCardExpanded:';
const MAX_ACTIONS = 3;

const { sessionCards, triggerSessionCardAction } = useUiPlugins();
const expandedOverrides = reactive<Record<string, boolean>>({});

const visibleCards = computed<UiPluginSessionCardEntry[]>(() =>
  sessionCards.value.filter((card) => card.data !== null),
);

function readPersistedExpanded(key: string): boolean | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
  } catch {}
  return undefined;
}

function writePersistedExpanded(key: string, value: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${key}`, value ? 'true' : 'false');
  } catch {}
}

function isCardExpanded(card: UiPluginSessionCardEntry): boolean {
  if (card.data === null) return false;
  const override = expandedOverrides[card.key];
  if (override !== undefined) return override;
  const persisted = readPersistedExpanded(card.key);
  if (persisted !== undefined) return persisted;
  if (card.data.defaultExpanded === false) return false;
  if (card.data.defaultExpanded === true || visibleCards.value.length === 1) return true;
  return false;
}

function toggleCard(card: UiPluginSessionCardEntry): void {
  const next = !isCardExpanded(card);
  expandedOverrides[card.key] = next;
  writePersistedExpanded(card.key, next);
}

function collapsedSummary(card: UiPluginSessionCardEntry): string {
  const badge = card.data?.badge?.trim();
  if (badge) return badge;
  const firstValue = card.data?.rows?.[0]?.value?.trim();
  if (firstValue) return firstValue;
  return '';
}

function expandedBadge(card: UiPluginSessionCardEntry): string {
  const badge = card.data?.badge?.trim();
  if (!badge) return '';
  const duplicatedInRows = (card.data?.rows ?? []).some((row) => row.value.trim() === badge);
  return duplicatedInRows ? '' : badge;
}

function headingMeta(card: UiPluginSessionCardEntry): string {
  return isCardExpanded(card) ? expandedBadge(card) : collapsedSummary(card);
}

function statusToneClass(tone: PluginSessionCardTone | undefined): string {
  if (tone === 'success') return 'is-success';
  if (tone === 'warning') return 'is-warning';
  if (tone === 'danger') return 'is-danger';
  if (tone === 'info') return 'is-info';
  return 'is-neutral';
}

function showStatusDot(card: UiPluginSessionCardEntry): boolean {
  const tone = card.data?.tone;
  return tone === 'success' || tone === 'warning' || tone === 'danger' || tone === 'info';
}

function visibleActions(card: UiPluginSessionCardEntry): PluginSessionCardActionItem[] {
  return (card.data?.actions ?? []).slice(0, MAX_ACTIONS);
}

function progressWidth(ratio: number): string {
  if (!Number.isFinite(ratio)) return '0%';
  const clamped = Math.min(1, Math.max(0, ratio));
  return `${Math.round(clamped * 100)}%`;
}

function progressToneClass(tone: 'normal' | 'warning' | 'danger' | undefined): string {
  if (tone === 'warning') return 'is-warning';
  if (tone === 'danger') return 'is-danger';
  return 'is-normal';
}

function rowToneClass(tone: 'neutral' | 'warning' | 'danger' | 'success' | undefined): string {
  if (tone === 'success') return 'is-success';
  if (tone === 'warning') return 'is-warning';
  if (tone === 'danger') return 'is-danger';
  return 'is-neutral';
}
</script>

<template>
  <div v-if="visibleCards.length > 0" class="sipc">
    <section
      v-for="card in visibleCards"
      :key="card.key"
      class="sipc-section"
      :class="{ 'is-collapsed': !isCardExpanded(card) }"
      :data-plugin-card="card.key"
    >
      <button
        type="button"
        class="sipc-heading"
        :aria-expanded="isCardExpanded(card)"
        @click="toggleCard(card)"
      >
        <span class="sipc-title" :title="card.title">{{ card.title }}</span>
        <span
          v-if="headingMeta(card)"
          class="sipc-inline-summary"
          :class="statusToneClass(card.data?.tone)"
          :title="headingMeta(card)"
        >
          <span v-if="showStatusDot(card)" class="sipc-status-dot" aria-hidden="true" />
          <span class="sipc-status-text">{{ headingMeta(card) }}</span>
        </span>
        <Icon
          class="sipc-chevron"
          :class="{ collapsed: !isCardExpanded(card) }"
          name="chevron-down"
          size="sm"
        />
      </button>

      <div v-if="isCardExpanded(card)" class="sipc-body">
        <div
          v-if="card.data?.progress"
          class="sipc-progress"
          role="progressbar"
          :aria-label="card.title"
          :aria-valuemin="0"
          :aria-valuemax="100"
          :aria-valuenow="Math.round(Math.min(1, Math.max(0, card.data.progress.ratio)) * 100)"
        >
          <div
            class="sipc-progress-fill"
            :class="progressToneClass(card.data.progress.tone)"
            :style="{ width: progressWidth(card.data.progress.ratio) }"
          />
        </div>

        <dl v-if="card.data?.rows && card.data.rows.length > 0" class="sipc-rows">
          <div
            v-for="(row, index) in card.data.rows"
            :key="`${index}:${row.label}`"
            class="sipc-row"
          >
            <dt class="sipc-row-label" :title="row.label">{{ row.label }}</dt>
            <dd
              class="sipc-row-value"
              :class="rowToneClass(row.tone)"
              :title="row.value"
            >
              {{ row.value }}
            </dd>
          </div>
        </dl>

        <p
          v-if="card.data?.summary"
          class="sipc-summary"
          :title="card.data.summary"
        >
          {{ card.data.summary }}
        </p>

        <div v-if="visibleActions(card).length > 0" class="sipc-actions">
          <Button
            v-for="action in visibleActions(card)"
            :key="action.id"
            size="xs"
            variant="secondary"
            class="sipc-action-btn"
            :title="action.label"
            @click="triggerSessionCardAction(card.pluginId, action.targetId)"
          >
            <span class="sipc-action-label">{{ action.label }}</span>
          </Button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sipc {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.sipc-section {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  padding: var(--space-3) var(--space-4) var(--space-4);
}
.sipc-section.is-collapsed {
  padding-bottom: var(--space-3);
}
.sipc-section:not(:last-child)::after {
  content: "";
  position: absolute;
  right: var(--space-4);
  bottom: 0;
  left: var(--space-4);
  height: var(--p-hairline);
  background: var(--color-line);
}
.sipc-heading {
  width: 100%;
  min-width: 0;
  min-height: 28px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
}
.sipc-heading:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.sipc-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-inline-summary {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 116px;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.sipc-status-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-status-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: currentColor;
}
.sipc-inline-summary.is-info {
  color: var(--color-accent);
}
.sipc-inline-summary.is-success {
  color: var(--color-success);
}
.sipc-inline-summary.is-warning {
  color: var(--color-warning);
}
.sipc-inline-summary.is-danger {
  color: var(--color-danger);
}
.sipc-chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}
.sipc-chevron.collapsed {
  transform: rotate(-90deg);
}
.sipc-body {
  margin-top: var(--space-1-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.sipc-progress {
  height: var(--space-1);
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--color-line);
}
.sipc-progress-fill {
  height: 100%;
  border-radius: var(--radius-full);
  transition: width var(--duration-base) var(--ease-out);
}
.sipc-progress-fill.is-normal {
  background: var(--color-accent);
}
.sipc-progress-fill.is-warning {
  background: var(--color-warning);
}
.sipc-progress-fill.is-danger {
  background: var(--color-danger);
}
.sipc-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  margin: 0;
  min-width: 0;
}
.sipc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-width: 0;
  min-height: 20px;
  font-size: var(--text-xs);
}
.sipc-row-label {
  flex: none;
  max-width: 44%;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-row-value {
  flex: 1 1 0;
  min-width: 0;
  margin: 0;
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-row-value.is-neutral {
  color: var(--color-text);
}
.sipc-row-value.is-success {
  color: var(--color-success);
}
.sipc-row-value.is-warning {
  color: var(--color-warning);
}
.sipc-row-value.is-danger {
  color: var(--color-danger);
}
.sipc-summary {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.sipc-actions {
  margin-top: var(--space-05);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.sipc-action-btn {
  flex: 1 1 0;
  min-width: 0;
}
.sipc-action-btn :deep(.ui-button__content) {
  min-width: 0;
  max-width: 100%;
}
.sipc-action-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
