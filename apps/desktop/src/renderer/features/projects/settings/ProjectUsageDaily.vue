<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, SegmentedControl, Spinner } from '../../../ui';
import { safeGetString, safeSetString } from '../../../core/lib';
import { projectsStore } from '../../../client/stores';
import SettingsSection from './SettingsSection.vue';
import { countText } from './format';
import { chartDays, chartScale, labelStep, type Kind, KINDS, shortCount } from './dailyUsage';
import { projectActions } from '../../../client/composables/projectActions';

const props = defineProps<{ projectId: string }>();

const RANGE_KEY = 'kimi.projectSettings.usageDays';
const LABEL_WIDTH = 52;
const SLOT_GAP = 2;

const { t, locale } = useI18n();
const store = projectsStore();

const range = ref<7 | 30>(safeGetString(RANGE_KEY) === '7' ? 7 : 30);
const hidden = ref<ReadonlySet<Kind>>(new Set());
const failed = ref(false);
const active = ref<number | undefined>(undefined);
const focused = ref(false);
const width = ref(0);
const plot = ref<HTMLElement | null>(null);
let observer: ResizeObserver | undefined;

const report = computed(() => store.dailyUsageById[props.projectId]);

const kindLabels = computed<Record<Kind, string>>(() => ({
  input: t('projectSettings.usage.input'),
  output: t('projectSettings.usage.output'),
  cacheCreation: t('projectSettings.usage.cacheWrite'),
  cacheRead: t('projectSettings.usage.cacheRead'),
}));

const days = computed(() => (report.value === undefined ? [] : chartDays(report.value.days, range.value, new Date())));
const shown = computed(() => KINDS.filter((kind) => !hidden.value.has(kind)));
const scale = computed(() => chartScale(Math.max(0, ...days.value.map((day) => day.shownTotal(shown.value)))));
const step = computed(() => labelStep(range.value, width.value, LABEL_WIDTH));
/** When a day's slot is wide enough, every label sits centred under its bar. */
const centred = computed(() => {
  const count = days.value.length;
  return count > 0 && (width.value - SLOT_GAP * (count - 1)) / count >= LABEL_WIDTH;
});

const monthDay = computed(() => new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric' }));
const longDay = computed(() => new Intl.DateTimeFormat(locale.value, { weekday: 'short', month: 'short', day: 'numeric' }));

function partsText(day: (typeof days.value)[number]): string {
  return KINDS.map((kind) =>
    t('projectSettings.usage.dayPart', { label: kindLabels.value[kind], tokens: countText(day.tokens[kind]) }),
  ).join(', ');
}

function dayLabel(index: number): string {
  const day = days.value[index]!;
  const date = longDay.value.format(day.date);
  if (day.total === 0) return `${date}: ${t('projectSettings.usage.noUse')}`;
  return t('projectSettings.usage.day', { date, total: countText(day.total), parts: partsText(day) });
}

/** Today, then the last day before it with use, is where the keyboard starts. */
const home = computed(() => {
  const list = days.value;
  for (let index = list.length - 1; index >= 0; index -= 1) if (list[index]!.inProject) return index;
  return list.length - 1;
});
const focusIndex = computed(() => active.value ?? home.value);
const firstInProject = computed(() => days.value.findIndex((day) => day.inProject));

function setRange(value: 7 | 30): void {
  range.value = value;
  active.value = undefined;
  safeSetString(RANGE_KEY, String(value));
}

function toggle(kind: Kind): void {
  const next = new Set(hidden.value);
  if (next.has(kind)) next.delete(kind);
  else if (shown.value.length > 1) next.add(kind);
  hidden.value = next;
}

async function move(event: KeyboardEvent): Promise<void> {
  const last = days.value.length - 1;
  const first = Math.max(0, firstInProject.value);
  const now = focusIndex.value;
  const next =
    event.key === 'ArrowLeft' ? Math.max(first, now - 1)
    : event.key === 'ArrowRight' ? Math.min(last, now + 1)
    : event.key === 'Home' ? first
    : event.key === 'End' ? last
    : undefined;
  if (next === undefined) return;
  event.preventDefault();
  active.value = next;
  await nextTick();
  // Array refs in a v-for keep no order across re-renders, so the day is found by its index.
  plot.value?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus();
}

function onFocusIn(index: number): void {
  focused.value = true;
  active.value = index;
}

function onFocusOut(event: FocusEvent): void {
  if (plot.value?.contains(event.relatedTarget as Node | null)) return;
  focused.value = false;
  active.value = undefined;
}

const tooltipDay = computed(() => (active.value === undefined ? undefined : days.value[active.value]));
const tooltipVisible = computed(() => tooltipDay.value !== undefined && tooltipDay.value.inProject);
/** Beside the day, toward the middle of the plot, so it never covers the bar it is about. */
const tooltipStyle = computed(() => {
  const index = active.value ?? 0;
  const count = days.value.length;
  if ((index + 0.5) / count < 0.5) return { left: `calc(${((index + 1) / count) * 100}% + 6px)` };
  return { right: `calc(${((count - index) / count) * 100}% + 6px)` };
});

async function load(): Promise<void> {
  failed.value = false;
  try {
    await projectActions().loadDailyUsage(props.projectId);
  } catch {
    failed.value = report.value === undefined;
  }
}

onMounted(() => {
  void load();
  if (typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(([entry]) => {
    if (entry !== undefined) width.value = entry.contentRect.width;
  });
  if (plot.value !== null) observer.observe(plot.value);
});

onBeforeUnmount(() => observer?.disconnect());

function watchPlot(element: unknown): void {
  const next = (element as HTMLElement | null) ?? null;
  if (next === plot.value) return;
  if (plot.value !== null) observer?.unobserve(plot.value);
  plot.value = next;
  if (next !== null) observer?.observe(next);
}
</script>

<template>
  <SettingsSection :title="t('projectSettings.usage.daily')">
    <template #side>
      <SegmentedControl
        size="sm"
        :model-value="String(range)"
        :options="[
          { value: '7', label: t('projectSettings.usage.days', { n: 7 }) },
          { value: '30', label: t('projectSettings.usage.days', { n: 30 }) },
        ]"
        @update:model-value="setRange($event === '7' ? 7 : 30)"
      />
    </template>
    <div class="ps-group daily">
      <div v-if="report === undefined" class="ps-none waiting">
        <template v-if="failed">
          <span>{{ t('projectSettings.usage.dailyFailed') }}</span>
          <Button class="ps-small-button" variant="secondary" @click="load">{{ t('projectSettings.retry') }}</Button>
        </template>
        <template v-else>
          <Spinner size="sm" />
          <span>{{ t('projectSettings.usage.dailyLoading') }}</span>
        </template>
      </div>
      <div v-else class="chart">
        <div class="area">
          <div class="scale" aria-hidden="true">
            <span v-for="tick in scale.ticks" :key="tick" :style="{ bottom: `${(tick / scale.top) * 100}%` }">
              {{ shortCount(tick) }}
            </span>
          </div>
          <div
            :ref="watchPlot"
            class="plot"
            role="group"
            :aria-label="t('projectSettings.usage.chart', { n: range })"
            @keydown="move"
            @mouseleave="focused ? undefined : (active = undefined)"
          >
            <i
              v-for="tick in scale.ticks"
              :key="tick"
              class="line"
              aria-hidden="true"
              :style="{ bottom: `${(tick / scale.top) * 100}%` }"
            />
            <div
              v-for="(day, index) in days"
              :key="day.key"
              :data-index="index"
              class="slot"
              :class="{ before: !day.inProject, active: active === index && day.inProject }"
              :role="day.inProject ? 'img' : undefined"
              :aria-hidden="day.inProject ? undefined : 'true'"
              :aria-label="day.inProject ? dayLabel(index) : undefined"
              :tabindex="day.inProject ? (index === focusIndex ? 0 : -1) : undefined"
              @mouseenter="day.inProject ? (active = index) : undefined"
              @focus="onFocusIn(index)"
              @blur="onFocusOut"
            >
              <div v-if="day.shownTotal(shown) > 0" class="stack" :style="{ height: `${(day.shownTotal(shown) / scale.top) * 100}%` }">
                <i
                  v-for="kind in shown.filter((item) => day.tokens[item] > 0).toReversed()"
                  :key="kind"
                  :data-kind="kind"
                  :style="{ flexGrow: day.tokens[kind] }"
                />
              </div>
              <i v-else-if="day.inProject" class="none" />
            </div>
            <div v-if="tooltipVisible && tooltipDay" class="tip" :style="tooltipStyle" aria-hidden="true">
              <b>{{ longDay.format(tooltipDay.date) }}</b>
              <span class="tip-total">
                {{ tooltipDay.total === 0 ? t('projectSettings.usage.noUse') : countText(tooltipDay.shownTotal(shown)) }}
              </span>
              <span v-for="kind in KINDS" :key="kind" class="tip-row" :class="{ off: hidden.has(kind) }">
                <i :data-kind="kind" />{{ kindLabels[kind] }}<em>{{ countText(tooltipDay.tokens[kind]) }}</em>
              </span>
            </div>
          </div>
        </div>
        <div class="days" :class="{ centred }" aria-hidden="true">
          <span
            v-for="(day, index) in days"
            :key="day.key"
            :class="{ edge: index === 0, end: index === days.length - 1 }"
          >
            <template v-if="(days.length - 1 - index) % step === 0">{{ monthDay.format(day.date) }}</template>
          </span>
        </div>
        <div class="kinds" role="group" :aria-label="t('projectSettings.usage.kinds')">
          <button
            v-for="kind in KINDS"
            :key="kind"
            type="button"
            :aria-pressed="!hidden.has(kind)"
            :disabled="!hidden.has(kind) && shown.length === 1"
            :class="{ off: hidden.has(kind) }"
            @click="toggle(kind)"
          >
            <i :data-kind="kind" />{{ kindLabels[kind] }}
          </button>
        </div>
      </div>
    </div>
  </SettingsSection>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
:deep(.ui-seg) { background: var(--color-well); }
.waiting { gap: var(--space-3); min-height: 236px; }
.chart { padding: var(--space-4) var(--space-4) var(--space-3); }
.area { display: flex; height: 160px; }
.scale { position: relative; flex: none; width: 34px; margin-right: var(--space-2); }
.scale span { position: absolute; right: 0; transform: translateY(50%); font-size: 11px; line-height: 14px; color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
.plot { position: relative; display: flex; flex: 1; min-width: 0; align-items: flex-end; gap: 2px; border-bottom: var(--p-hairline) solid var(--color-line); }
.line { position: absolute; left: 0; right: 0; height: 0; border-top: var(--p-hairline) solid var(--color-line); opacity: 0.7; pointer-events: none; }
.slot { position: relative; display: flex; flex: 1 1 0; min-width: 0; height: 100%; align-items: flex-end; justify-content: center; border-radius: 4px 4px 0 0; outline: none; }
.slot:not(.before) { cursor: default; }
.slot.active { background: var(--color-fill-1); }
.slot:focus-visible { box-shadow: inset var(--p-focus-ring); }
.stack { display: flex; flex-direction: column; width: min(70%, 22px); min-height: 2px; border-radius: 3px 3px 0 0; overflow: hidden; }
.stack i { flex-basis: 0; min-height: 1px; }
.none { width: min(70%, 22px); height: 2px; border-radius: 1px; background: var(--color-line); }
[data-kind='input'] { background: var(--color-usage-input); }
[data-kind='output'] { background: var(--color-usage-output); }
[data-kind='cacheCreation'] { background: var(--color-usage-cache-write); }
[data-kind='cacheRead'] { background: var(--color-usage-cache-read); }
.tip { position: absolute; top: 0; z-index: 1; display: grid; gap: 2px; min-width: 150px; padding: 8px 10px; border-radius: var(--radius-md); background: var(--color-menu-bg); box-shadow: var(--shadow-menu); font-size: var(--text-xs); line-height: 18px; pointer-events: none; white-space: nowrap; }
.tip b { font-weight: var(--weight-medium); }
.tip-total { margin-bottom: 2px; font-size: var(--text-base); font-weight: var(--weight-medium); line-height: 20px; }
.tip-row { display: flex; align-items: center; gap: 6px; color: var(--color-text-muted); }
.tip-row.off { opacity: 0.55; }
.tip-row i { flex: none; width: 8px; height: 8px; border-radius: 2px; }
.tip-row em { margin-left: auto; padding-left: var(--space-3); font-style: normal; color: var(--color-text); font-variant-numeric: tabular-nums; }
.days { display: flex; gap: 2px; height: 18px; margin: 6px 0 0 42px; }
.days span { position: relative; flex: 1 1 0; min-width: 0; font-size: 11px; line-height: 18px; color: var(--color-text-muted); text-align: center; white-space: nowrap; overflow: visible; }
.days span:not(:empty) { display: flex; justify-content: center; }
.days span.end:not(:empty) { justify-content: flex-end; }
.days span.edge:not(:empty) { justify-content: flex-start; }
.days.centred span:not(:empty) { justify-content: center; }
.kinds { display: flex; flex-wrap: wrap; gap: 2px var(--space-1); margin: var(--space-2) 0 0 34px; }
.kinds button { display: inline-flex; align-items: center; gap: 7px; height: 26px; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-md); background: none; color: var(--color-text-muted); font: inherit; font-size: var(--text-xs); cursor: pointer; }
.kinds button:hover:not(:disabled) { background: var(--color-fill-1); color: var(--color-text); }
.kinds button:disabled { cursor: default; }
.kinds button:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.kinds i { flex: none; width: 8px; height: 8px; border-radius: 2px; }
.kinds button.off { color: var(--color-text-faint); text-decoration: line-through; }
.kinds button.off i { background: none; box-shadow: inset 0 0 0 1.5px var(--color-line-strong, var(--color-line)); }
</style>
