<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Tooltip } from '@moonshot-ai/app-ui';

export interface ProjectExampleTemplate {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

const props = withDefaults(
  defineProps<{
    compact?: boolean;
  }>(),
  {
    compact: false,
  },
);

const emit = defineEmits<{
  useExample: [template: ProjectExampleTemplate];
}>();

const { t } = useI18n();

type ExampleId = 'launch' | 'migration' | 'research' | 'design';
type ThreadState = 'done' | 'working' | 'waiting_on_you';

interface ExampleSpec {
  readonly id: ExampleId;
  readonly icon: string;
  readonly file2Kind: 'uploaded' | 'workspace';
}

const EXAMPLES: readonly ExampleSpec[] = [
  { id: 'launch', icon: 'target', file2Kind: 'workspace' },
  { id: 'migration', icon: 'code', file2Kind: 'workspace' },
  { id: 'research', icon: 'microscope', file2Kind: 'uploaded' },
  { id: 'design', icon: 'sliders', file2Kind: 'workspace' },
];

interface PillarSpec {
  readonly key: 'context' | 'memory' | 'threads';
  readonly icon: string;
}

const PILLARS: readonly PillarSpec[] = [
  { key: 'context', icon: 'file-text' },
  { key: 'memory', icon: 'thinking' },
  { key: 'threads', icon: 'side-chat' },
];

const AUTO_CYCLE_MS = 7000;

const activeIndex = ref(0);
const slideDir = ref<'next' | 'prev'>('next');
const collapsed = ref(false);
const pausedByUser = ref(false);
const pointerInside = ref(false);
const focusInside = ref(false);
const reducedMotion = ref(false);

let cycleTimer: ReturnType<typeof setInterval> | null = null;
let motionQuery: MediaQueryList | null = null;

const activeSpec = computed(() => EXAMPLES[activeIndex.value]!);

const activeView = computed(() => {
  const id = activeSpec.value.id;
  const base = `projects.hub.showcase.examples.${id}`;
  return {
    id,
    icon: activeSpec.value.icon,
    tab: t(`${base}.tab`),
    name: t(`${base}.name`),
    category: t(`${base}.category`),
    description: t(`${base}.description`),
    prompt: t(`${base}.prompt`),
    reply: t(`${base}.reply`),
    instructions: t(`${base}.instructions`),
    threads: [
      {
        title: t(`${base}.thread1Title`),
        summary: t(`${base}.thread1Summary`),
        status: 'done' as ThreadState,
      },
      {
        title: t(`${base}.thread2Title`),
        summary: t(`${base}.thread2Summary`),
        status: 'working' as ThreadState,
      },
      {
        title: t(`${base}.thread3Title`),
        summary: t(`${base}.thread3Summary`),
        status: 'waiting_on_you' as ThreadState,
      },
    ],
    memoryFiles: ['MEMORY.md', t(`${base}.memory2`)],
    files: [
      { name: t(`${base}.file1`), kind: 'uploaded' as const },
      { name: t(`${base}.file2`), kind: activeSpec.value.file2Kind },
    ],
  };
});

function threadIcon(status: ThreadState): string {
  if (status === 'done') return 'check';
  if (status === 'working') return 'sparkles';
  return 'alert-triangle';
}

function threadStatusLabel(status: ThreadState): string {
  return t(`projects.overview.filters.${status}`);
}

const shouldAutoCycle = computed(
  () =>
    !collapsed.value &&
    !pausedByUser.value &&
    !pointerInside.value &&
    !focusInside.value &&
    !reducedMotion.value,
);

function stopCycle(): void {
  if (cycleTimer !== null) {
    clearInterval(cycleTimer);
    cycleTimer = null;
  }
}

function startCycle(): void {
  stopCycle();
  if (!shouldAutoCycle.value) return;
  cycleTimer = setInterval(() => {
    slideDir.value = 'next';
    activeIndex.value = (activeIndex.value + 1) % EXAMPLES.length;
  }, AUTO_CYCLE_MS);
}

watch(shouldAutoCycle, (active) => {
  if (active) startCycle();
  else stopCycle();
});

function selectIndex(index: number): void {
  const normalized = ((index % EXAMPLES.length) + EXAMPLES.length) % EXAMPLES.length;
  if (normalized === activeIndex.value) return;
  slideDir.value = normalized > activeIndex.value ? 'next' : 'prev';
  activeIndex.value = normalized;
  if (shouldAutoCycle.value) startCycle();
}

function stepPrev(): void {
  slideDir.value = 'prev';
  activeIndex.value = (activeIndex.value - 1 + EXAMPLES.length) % EXAMPLES.length;
  if (shouldAutoCycle.value) startCycle();
}

function stepNext(): void {
  slideDir.value = 'next';
  activeIndex.value = (activeIndex.value + 1) % EXAMPLES.length;
  if (shouldAutoCycle.value) startCycle();
}

function onTabKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    stepNext();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    stepPrev();
  }
}

function handleUseTemplate(): void {
  emit('useExample', {
    name: activeView.value.name,
    description: activeView.value.description,
    instructions: activeView.value.instructions,
  });
}

function onMotionChange(event: MediaQueryListEvent): void {
  reducedMotion.value = event.matches;
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion.value = motionQuery.matches;
    motionQuery.addEventListener('change', onMotionChange);
  }
  startCycle();
});

onBeforeUnmount(() => {
  stopCycle();
  motionQuery?.removeEventListener('change', onMotionChange);
});
</script>

<template>
  <section class="ps-root" :class="{ compact: props.compact }">
    <div v-if="!props.compact" class="ps-pillars">
      <div v-for="pillar in PILLARS" :key="pillar.key" class="ps-pillar">
        <span class="ps-pillar-ic" aria-hidden="true">
          <Icon :name="pillar.icon" size="sm" />
        </span>
        <div class="ps-pillar-copy">
          <h2 class="ps-pillar-title">{{ t(`projects.hub.showcase.pillars.${pillar.key}Title`) }}</h2>
          <p class="ps-pillar-body">{{ t(`projects.hub.showcase.pillars.${pillar.key}Body`) }}</p>
        </div>
      </div>
    </div>

    <div class="ps-section-head">
      <h2 class="ps-section-title">{{ t('projects.hub.showcase.sectionTitle') }}</h2>
      <button
        v-if="props.compact"
        type="button"
        class="ps-toggle"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <span>{{ collapsed ? t('projects.hub.showcase.toggleShow') : t('projects.hub.showcase.toggleHide') }}</span>
        <Icon :name="collapsed ? 'chevron-down' : 'chevron-up'" size="sm" />
      </button>
    </div>

    <div class="ps-collapse-wrap" :class="{ open: !collapsed }">
      <div class="ps-collapse-inner">
        <div
          class="ps-showcase"
          @mouseenter="pointerInside = true"
          @mouseleave="pointerInside = false"
          @focusin="focusInside = true"
          @focusout="focusInside = false"
        >
          <div class="ps-tabs-bar">
            <div class="ps-tabs" role="tablist" :aria-label="t('projects.hub.showcase.sectionTitle')" @keydown="onTabKeydown">
              <button
                v-for="(spec, idx) in EXAMPLES"
                :key="spec.id"
                type="button"
                role="tab"
                class="ps-tab"
                :class="{ active: idx === activeIndex }"
                :aria-selected="idx === activeIndex"
                @click="selectIndex(idx)"
              >
                <Icon :name="spec.icon" size="sm" class="ps-tab-ic" aria-hidden="true" />
                <span>{{ t(`projects.hub.showcase.examples.${spec.id}.tab`) }}</span>
              </button>
            </div>
          </div>

          <div class="ps-stage">
            <Transition :name="slideDir === 'next' ? 'ps-next' : 'ps-prev'" mode="out-in">
              <div :key="activeView.id" class="ps-slide">
                <div class="ps-slide-head">
                  <div class="ps-slide-title-group">
                    <div class="ps-slide-title-row">
                      <h3 class="ps-slide-name">{{ activeView.name }}</h3>
                      <span class="ps-category">{{ activeView.category }}</span>
                    </div>
                    <p class="ps-slide-desc">{{ activeView.description }}</p>
                  </div>
                  <Button variant="secondary" size="sm" @click="handleUseTemplate">
                    <Icon name="plus" size="sm" />
                    <span>{{ t('projects.hub.showcase.useTemplate') }}</span>
                  </Button>
                </div>

                <div class="ps-workspace">
                  <div class="ps-col-chat">
                    <span class="ps-col-label">{{ t('projects.hub.showcase.coordinatorLabel') }}</span>
                    <div class="ps-prompt">{{ activeView.prompt }}</div>
                    <p class="ps-reply">{{ activeView.reply }}</p>
                    <div class="ps-threads">
                      <div v-for="thread in activeView.threads" :key="thread.title" class="ps-thread">
                        <Icon
                          :name="threadIcon(thread.status)"
                          size="sm"
                          class="ps-thread-ic"
                          :class="`st-${thread.status}`"
                          aria-hidden="true"
                        />
                        <div class="ps-thread-body">
                          <div class="ps-thread-top">
                            <span class="ps-thread-title">{{ thread.title }}</span>
                            <span class="ps-thread-state" :class="`st-${thread.status}`">
                              {{ threadStatusLabel(thread.status) }}
                            </span>
                          </div>
                          <p class="ps-thread-summary">{{ thread.summary }}</p>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div class="ps-col-ctx">
                    <span class="ps-col-label">{{ t('projects.hub.showcase.contextLabel') }}</span>

                    <div class="ps-ctx-group">
                      <span class="ps-ctx-title">{{ t('projects.hub.showcase.instructionsLabel') }}</span>
                      <p class="ps-ctx-instr">{{ activeView.instructions }}</p>
                    </div>

                    <div class="ps-ctx-group">
                      <span class="ps-ctx-title">{{ t('projects.hub.showcase.memoryLabel') }}</span>
                      <div class="ps-ctx-list">
                        <div v-for="mem in activeView.memoryFiles" :key="mem" class="ps-ctx-row">
                          <Icon name="file-text" size="sm" class="ps-ctx-ic" aria-hidden="true" />
                          <span class="ps-ctx-name">{{ mem }}</span>
                        </div>
                      </div>
                    </div>

                    <div class="ps-ctx-group">
                      <span class="ps-ctx-title">{{ t('projects.hub.showcase.filesLabel') }}</span>
                      <div class="ps-ctx-list">
                        <div v-for="file in activeView.files" :key="file.name" class="ps-ctx-row">
                          <Icon
                            :name="file.kind === 'workspace' ? 'link' : 'file-text'"
                            size="sm"
                            class="ps-ctx-ic"
                            aria-hidden="true"
                          />
                          <span class="ps-ctx-name">{{ file.name }}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Transition>

            <footer class="ps-foot">
              <div class="ps-dots">
                <button
                  v-for="(spec, idx) in EXAMPLES"
                  :key="spec.id"
                  type="button"
                  class="ps-dot"
                  :class="{ active: idx === activeIndex }"
                  :aria-label="t(`projects.hub.showcase.examples.${spec.id}.tab`)"
                  :aria-pressed="idx === activeIndex"
                  @click="selectIndex(idx)"
                />
                <span class="ps-counter">
                  {{ t('projects.hub.showcase.counter', { current: activeIndex + 1, total: EXAMPLES.length }) }}
                </span>
              </div>
              <div class="ps-nav">
                <Tooltip :text="pausedByUser ? t('projects.hub.showcase.resumeAuto') : t('projects.hub.showcase.pauseAuto')">
                  <IconButton
                    size="sm"
                    :label="pausedByUser ? t('projects.hub.showcase.resumeAuto') : t('projects.hub.showcase.pauseAuto')"
                    @click="pausedByUser = !pausedByUser"
                  >
                    <Icon :name="pausedByUser ? 'play' : 'pause'" size="sm" />
                  </IconButton>
                </Tooltip>
                <Tooltip :text="t('projects.hub.showcase.previous')">
                  <IconButton size="sm" :label="t('projects.hub.showcase.previous')" @click="stepPrev">
                    <Icon name="chevron-left" size="sm" />
                  </IconButton>
                </Tooltip>
                <Tooltip :text="t('projects.hub.showcase.next')">
                  <IconButton size="sm" :label="t('projects.hub.showcase.next')" @click="stepNext">
                    <Icon name="chevron-right" size="sm" />
                  </IconButton>
                </Tooltip>
              </div>
            </footer>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ps-root {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  font-family: var(--font-ui);
}
.ps-root.compact {
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-top: var(--p-hairline) solid var(--color-subtle);
}
.ps-pillars {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-5);
}
.ps-pillar {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
}
.ps-pillar-ic {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ps-pillar-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ps-pillar-title {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.4;
}
.ps-pillar-body {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.55;
}
.ps-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.ps-section-title {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--color-text-muted);
}
.ps-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  border: none;
  background: transparent;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font: var(--weight-medium) var(--text-xs)/1.4 var(--font-ui);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.ps-toggle:hover {
  background: var(--color-hover);
  color: var(--color-text-strong);
}
.ps-collapse-wrap {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition: grid-template-rows var(--duration-slow) var(--ease-out), opacity var(--duration-base) var(--ease-out);
}
.ps-collapse-wrap.open {
  grid-template-rows: 1fr;
  opacity: 1;
}
.ps-collapse-inner {
  overflow: hidden;
  min-height: 0;
}
.ps-showcase {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.ps-tabs-bar {
  display: flex;
  align-items: center;
}
.ps-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  padding: 3px;
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
}
.ps-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  border: none;
  background: transparent;
  padding: 6px var(--space-3);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font: var(--weight-medium) var(--text-xs)/1.3 var(--font-ui);
  cursor: pointer;
  transition: background var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}
.ps-tab:hover:not(.active) {
  color: var(--color-text);
}
.ps-tab.active {
  background: var(--color-surface-raised);
  color: var(--color-text-strong);
  box-shadow: var(--shadow-xs);
}
.ps-tab:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.ps-tab-ic {
  flex: none;
  opacity: 0.78;
}
.ps-stage {
  border-radius: var(--radius-xl);
  background: var(--color-fill-1);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ps-slide {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ps-slide-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}
.ps-slide-title-group {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ps-slide-title-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.ps-slide-name {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.35;
}
.ps-category {
  padding: 2px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
  line-height: 1.4;
}
.ps-slide-desc {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  line-height: 1.5;
}
.ps-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: var(--space-5);
  padding-top: var(--space-4);
  border-top: var(--p-hairline) solid var(--color-subtle);
}
.ps-col-chat {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.ps-col-ctx {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding-left: var(--space-5);
  border-left: var(--p-hairline) solid var(--color-subtle);
}
.ps-col-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--color-text-faint);
}
.ps-prompt {
  padding: 10px var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  font-size: var(--text-xs);
  color: var(--color-text-strong);
  line-height: 1.55;
}
.ps-reply {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.5;
}
.ps-threads {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.ps-thread {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
}
.ps-thread-ic {
  flex: none;
  margin-top: 2px;
}
.ps-thread-ic.st-done {
  color: var(--color-done);
}
.ps-thread-ic.st-working {
  color: var(--color-accent);
}
.ps-thread-ic.st-waiting_on_you {
  color: var(--color-warning);
}
.ps-thread-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ps-thread-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.ps-thread-title {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.4;
}
.ps-thread-state {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-full);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: 1.5;
}
.ps-thread-state.st-done {
  background: var(--color-done-soft);
  color: var(--color-done);
}
.ps-thread-state.st-working {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.ps-thread-state.st-waiting_on_you {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}
.ps-thread-summary {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.45;
}
.ps-ctx-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}
.ps-ctx-title {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
}
.ps-ctx-instr {
  margin: 0;
  padding: 10px var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  font-size: var(--text-xs);
  color: var(--color-text);
  line-height: 1.55;
}
.ps-ctx-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}
.ps-ctx-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 7px var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
}
.ps-ctx-ic {
  flex: none;
  color: var(--color-text-faint);
}
.ps-ctx-name {
  font-size: var(--text-xs);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ps-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-top: var(--space-2);
  border-top: var(--p-hairline) solid var(--color-subtle);
}
.ps-dots {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
}
.ps-dot {
  width: 6px;
  height: 6px;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-fill-3);
  cursor: pointer;
  transition: width var(--duration-base) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.ps-dot:hover {
  background: var(--color-fill-4);
}
.ps-dot.active {
  width: 20px;
  background: var(--color-accent);
}
.ps-dot:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.ps-counter {
  margin-left: var(--space-1-5);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.ps-nav {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
.ps-next-enter-active,
.ps-next-leave-active,
.ps-prev-enter-active,
.ps-prev-leave-active {
  transition: opacity var(--duration-base) var(--ease-out), transform var(--duration-base) var(--ease-out);
}
.ps-next-enter-from {
  opacity: 0;
  transform: translateX(10px);
}
.ps-next-leave-to {
  opacity: 0;
  transform: translateX(-10px);
}
.ps-prev-enter-from {
  opacity: 0;
  transform: translateX(-10px);
}
.ps-prev-leave-to {
  opacity: 0;
  transform: translateX(10px);
}
@media (max-width: 760px) {
  .ps-pillars {
    grid-template-columns: 1fr;
    gap: var(--space-4);
  }
  .ps-workspace {
    grid-template-columns: 1fr;
  }
  .ps-col-ctx {
    padding-left: 0;
    padding-top: var(--space-4);
    border-left: none;
    border-top: var(--p-hairline) solid var(--color-subtle);
  }
  .ps-slide-head {
    flex-direction: column;
    align-items: flex-start;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ps-toggle,
  .ps-collapse-wrap,
  .ps-tab,
  .ps-dot,
  .ps-next-enter-active,
  .ps-next-leave-active,
  .ps-prev-enter-active,
  .ps-prev-leave-active {
    transition: none;
  }
}
</style>
