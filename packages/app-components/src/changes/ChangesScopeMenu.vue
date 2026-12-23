<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitCommitSummary, GitRefSummary } from '@moonshot-ai/app-core/api';
import type { BaseCheck } from '@moonshot-ai/app-client/composables';
import type { ChangesPanelScope } from '@moonshot-ai/app-client/stores';
import {
  Badge,
  focusMenuContainerItem,
  Icon,
  isImeKeyEvent,
  Menu,
  MenuItem,
  menuNavigationIndex,
  MenuSearch,
  Spinner,
} from '@moonshot-ai/app-ui';
import { formatCommitCount, type BranchCommits } from './branchCommits';

export interface ScopeMenuCounts {
  turn: number;
  uncommitted: number;
  staged: number;
  unstaged: number;
  branch: number;
}

const props = defineProps<{
  mode: 'scope' | 'base';
  olderHost?: boolean;
  scope: ChangesPanelScope;
  commitSha: string | null;
  baseRef: string | null;
  defaultBranch?: string;
  counts: ScopeMenuCounts;
  commits: readonly GitCommitSummary[];
  refs: readonly GitRefSummary[];
  branchCommits: BranchCommits | null;
  checkBase?: (ref: string) => Promise<BaseCheck>;
}>();

const emit = defineEmits<{
  selectScope: [scope: ChangesPanelScope];
  selectCommit: [sha: string];
  selectBase: [ref: string];
}>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const listRef = ref<HTMLElement | null>(null);
const searchInput = ref<InstanceType<typeof MenuSearch> | null>(null);
const subView = ref<'root' | 'commits'>('root');
const query = ref('');
const activeIndex = ref(0);

defineExpose({ el: computed(() => menuRef.value?.el ?? null) });

watch(
  () => props.mode,
  (mode) => {
    subView.value = 'root';
    query.value = '';
    activeIndex.value = 0;
    if (mode === 'base') void nextTick(() => searchInput.value?.focus());
  },
  { immediate: true },
);

async function openCommits(): Promise<void> {
  subView.value = 'commits';
  query.value = '';
  activeIndex.value = Math.max(0, filteredCommits.value.findIndex((c) => c.sha === props.commitSha));
  await nextTick();
  searchInput.value?.focus();
}

async function backToRoot(): Promise<void> {
  subView.value = 'root';
  query.value = '';
  await nextTick();
  menuRef.value?.el?.querySelector<HTMLElement>('.ui-menu-item[aria-checked="true"]')?.focus();
}

watch(
  () => props.olderHost,
  (older) => {
    if (older && subView.value === 'commits') void backToRoot();
  },
);

const filteredCommits = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.commits;
  return props.commits.filter(
    (c) => c.sha.toLowerCase().startsWith(q) || c.shortSha.toLowerCase().startsWith(q) || c.subject.toLowerCase().includes(q),
  );
});

const baseOptions = computed(() => {
  const names: string[] = [];
  if (props.defaultBranch) names.push(props.defaultBranch);
  for (const ref of props.refs) {
    if (!names.includes(ref.name)) names.push(ref.name);
  }
  const q = query.value.trim().toLowerCase();
  return q ? names.filter((name) => name.toLowerCase().includes(q)) : names;
});

const typedRef = computed(() => {
  const q = query.value.trim();
  if (!q || baseOptions.value.includes(q)) return null;
  return q;
});

const optionCount = computed(() => {
  if (subView.value === 'commits') return filteredCommits.value.length;
  return baseOptions.value.length + (typedRef.value ? 1 : 0);
});

const checkingBase = ref<string | null>(null);
const baseProblem = ref<string | null>(null);
let baseTicket = 0;

function forgetBaseCheck(): void {
  baseTicket += 1;
  checkingBase.value = null;
  baseProblem.value = null;
}

async function chooseBase(name: string): Promise<void> {
  if (checkingBase.value === name) return;
  forgetBaseCheck();
  const ticket = baseTicket;
  checkingBase.value = name;
  const result = (await props.checkBase?.(name)) ?? 'found';
  if (ticket !== baseTicket) return;
  checkingBase.value = null;
  if (result === 'found') emit('selectBase', name);
  else baseProblem.value = t(result === 'missing' ? 'diff.baseNotFound' : 'diff.baseCheckFailed', { ref: name });
}

onBeforeUnmount(forgetBaseCheck);

watch(query, () => {
  activeIndex.value = 0;
  forgetBaseCheck();
});

watch(optionCount, (count) => {
  if (activeIndex.value >= count) activeIndex.value = Math.max(0, count - 1);
});

function revealActive(): void {
  listRef.value?.querySelector<HTMLElement>('.ui-menu-item.is-active')?.scrollIntoView({ block: 'nearest' });
}

function onNavigate(key: 'ArrowDown' | 'ArrowUp'): void {
  const next = menuNavigationIndex(key, false, activeIndex.value, optionCount.value);
  if (next === null || next < 0) return;
  activeIndex.value = next;
  void nextTick(revealActive);
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (props.mode === 'base' && query.value) {
      event.preventDefault();
      event.stopPropagation();
      query.value = '';
      return;
    }
    if (subView.value === 'commits') {
      event.preventDefault();
      event.stopPropagation();
      void backToRoot();
      return;
    }
  }
  if (event.defaultPrevented) return;
  if (event.key === 'Backspace' && subView.value === 'commits' && !query.value && document.activeElement?.tagName !== 'INPUT') {
    event.preventDefault();
    void backToRoot();
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (props.mode === 'scope' && subView.value === 'root') {
      focusMenuContainerItem(menuRef.value?.el, event.key, event.shiftKey);
    } else {
      onNavigate(event.key);
      searchInput.value?.focus();
    }
  }
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || isImeKeyEvent(event)) return;
  event.preventDefault();
  if (subView.value === 'commits') {
    const hit = filteredCommits.value[activeIndex.value];
    if (hit) emit('selectCommit', hit.sha);
    return;
  }
  if (activeIndex.value < baseOptions.value.length) {
    const name = baseOptions.value[activeIndex.value];
    if (name) void chooseBase(name);
  } else if (typedRef.value) {
    void chooseBase(typedRef.value);
  }
}

function formatCount(n: number): string {
  return n > 0 ? t(n === 1 ? 'diff.fileCountOne' : 'diff.fileCountOther', { number: n }) : t('diff.none');
}

function formatBranchCount(): string {
  if (props.scope === 'branch') return formatCount(props.counts.branch);
  const commits = props.branchCommits;
  if (commits === null) return '';
  return commits.count > 0 ? formatCommitCount(commits, t) : t('diff.none');
}

const UPDATE_COMMAND = 'kimi upgrade';

const scopeRows = computed(() => [
  { scope: 'turn' as const, label: t('diff.scopeTurn'), desc: '', count: formatCount(props.counts.turn), dividerAfter: true },
  { scope: 'uncommitted' as const, label: t('diff.scopeUncommitted'), desc: t('diff.scopeUncommittedDesc'), count: formatCount(props.counts.uncommitted), dividerAfter: false },
  { scope: 'staged' as const, label: t('diff.scopeStaged'), desc: t('diff.scopeStagedDesc'), count: formatCount(props.counts.staged), dividerAfter: false },
  { scope: 'unstaged' as const, label: t('diff.scopeUnstaged'), desc: t('diff.scopeUnstagedDesc'), count: formatCount(props.counts.unstaged), dividerAfter: true },
].filter((row) => !props.olderHost || row.scope === 'turn' || row.scope === 'uncommitted'));
</script>

<template>
  <Menu ref="menuRef" class="csm" role="dialog" @click.stop @keydown="onMenuKeydown">
    <template v-if="mode === 'scope' && subView === 'root'">
      <template v-for="row in scopeRows" :key="row.scope">
        <MenuItem
          class="csm-row"
          role="menuitemradio"
          :aria-checked="scope === row.scope"
          @click="emit('selectScope', row.scope)"
        >
          <span class="csm-check-slot"><Icon v-if="scope === row.scope" name="check" size="sm" /></span>
          <span class="csm-body">
            <span class="csm-label">{{ row.label }}</span>
            <span v-if="row.desc" class="csm-desc">{{ row.desc }}</span>
          </span>
          <span class="csm-right">{{ row.count }}</span>
        </MenuItem>
        <MenuItem v-if="row.dividerAfter" separator />
      </template>
      <template v-if="olderHost">
        <MenuItem separator />
        <i18n-t keypath="diff.olderHostNote" tag="div" class="csm-note" role="note">
          <template #command><code>{{ UPDATE_COMMAND }}</code></template>
        </i18n-t>
      </template>
      <template v-else>
        <MenuItem
          class="csm-row"
          role="menuitemradio"
          :aria-checked="scope === 'commit'"
          has-popup="menu"
          @click="openCommits"
        >
          <span class="csm-check-slot"><Icon v-if="scope === 'commit'" name="check" size="sm" /></span>
          <span class="csm-body"><span class="csm-label">{{ t('diff.scopeCommit') }}…</span></span>
          <span class="csm-right csm-chevron"><Icon name="chevron-right" size="sm" /></span>
        </MenuItem>
        <MenuItem
          class="csm-row"
          role="menuitemradio"
          :aria-checked="scope === 'branch'"
          @click="emit('selectScope', 'branch')"
        >
          <span class="csm-check-slot"><Icon v-if="scope === 'branch'" name="check" size="sm" /></span>
          <span class="csm-body"><span class="csm-label">{{ t('diff.scopeBranch') }}</span></span>
          <span class="csm-right">{{ formatBranchCount() }}</span>
        </MenuItem>
      </template>
    </template>

    <template v-else-if="mode === 'scope'">
      <MenuItem @click="backToRoot">
        <Icon name="chevron-left" size="sm" />
        <b>{{ t('diff.pickCommit') }}</b>
      </MenuItem>
      <MenuSearch
        ref="searchInput"
        v-model="query"
        class="csm-search"
        :placeholder="t('diff.searchCommits')"
        :aria-label="t('diff.searchCommits')"
        @keydown="onSearchKeydown"
        @navigate="onNavigate"
      />
      <div ref="listRef" class="csm-list">
        <div v-if="filteredCommits.length === 0" class="csm-empty">{{ t('diff.noCommits') }}</div>
        <MenuItem
          v-for="(commit, index) in filteredCommits"
          :key="commit.sha"
          class="csm-row"
          role="option"
          :aria-selected="scope === 'commit' && commitSha === commit.sha"
          :active="activeIndex === index"
          @mousemove="activeIndex = index"
          @click="emit('selectCommit', commit.sha)"
        >
          <span class="csm-check-slot"><Icon v-if="scope === 'commit' && commitSha === commit.sha" name="check" size="sm" /></span>
          <span class="csm-body">
            <span class="csm-commit">
              <span class="csm-sha">{{ commit.shortSha }}</span>
              <Badge v-if="commit.local" size="sm" variant="info">{{ t('diff.thisBranch') }}</Badge>
            </span>
            <span class="csm-desc" :data-tip="commit.subject" data-tip-when="cut">{{ commit.subject }}</span>
          </span>
        </MenuItem>
      </div>
    </template>

    <template v-else>
      <MenuSearch
        ref="searchInput"
        v-model="query"
        class="csm-search"
        :placeholder="t('diff.searchBase')"
        :aria-label="t('diff.searchBase')"
        @keydown="onSearchKeydown"
        @navigate="onNavigate"
      />
      <div ref="listRef" class="csm-list">
        <MenuItem
          v-for="(name, index) in baseOptions"
          :key="name"
          class="csm-row"
          role="option"
          :aria-selected="baseRef === name"
          :active="activeIndex === index"
          @mousemove="activeIndex = index"
          :aria-busy="checkingBase === name"
          @click="chooseBase(name)"
        >
          <span class="csm-check-slot"><Spinner v-if="checkingBase === name" size="sm" /><Icon v-else-if="baseRef === name" name="check" size="sm" /></span>
          <span class="csm-label" :data-tip="name" data-tip-when="cut">{{ name }}</span>
          <Badge v-if="name === defaultBranch" size="sm" variant="info">{{ t('diff.defaultBranch') }}</Badge>
        </MenuItem>
        <MenuItem
          v-if="typedRef"
          role="option"
          :active="activeIndex === baseOptions.length"
          @mousemove="activeIndex = baseOptions.length"
          :aria-busy="checkingBase === typedRef"
          @click="chooseBase(typedRef!)"
        >
          <span class="csm-check-slot"><Spinner v-if="checkingBase === typedRef" size="sm" /><Icon v-else name="git-branch-cloud" size="sm" /></span>
          <span class="csm-label">{{ t('diff.compareWith', { ref: typedRef }) }}</span>
        </MenuItem>
      </div>
      <div class="csm-problem" role="status">
        <template v-if="baseProblem"><Icon name="alert-triangle" size="sm" /><span>{{ baseProblem }}</span></template>
      </div>
    </template>
  </Menu>
</template>

<style scoped>
.csm {
  width: 320px;
  max-width: calc(100vw - 16px);
  max-height: min(460px, calc(100vh - 16px));
  overflow-x: hidden;
  overflow-y: auto;
}
.csm > * {
  flex: none;
}
.csm-commit {
  display: flex;
  align-items: center;
  gap: 8px;
}
.csm-row {
  align-items: center;
}
.csm-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.csm-label,
.csm-desc {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.csm-desc {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.csm-right {
  margin-left: auto;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex: none;
}
.csm-check-slot {
  width: 16px;
  display: inline-flex;
  justify-content: center;
  flex: none;
}
.csm-check-slot :deep(svg) {
  color: var(--color-text);
}
.csm-chevron {
  display: inline-flex;
}
.csm-search {
  flex: none;
}
.csm > .csm-list {
  flex: 0 1 auto;
  min-height: 32px;
  max-height: 280px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.csm-problem {
  display: flex;
  gap: var(--space-2);
  color: var(--color-text);
  font-size: var(--text-xs);
  line-height: 16px;
  overflow-wrap: anywhere;
}
.csm-problem:not(:empty) {
  padding: var(--menu-item-padding-block) var(--menu-item-padding-inline);
}
.csm-problem > :deep(svg) {
  flex: none;
  color: var(--color-warning);
}
.csm-problem > span {
  min-width: 0;
}
.csm-note {
  padding: var(--menu-item-padding-block) var(--menu-item-padding-inline);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 16px;
}
.csm-note code {
  color: var(--color-text);
  font-family: var(--font-mono);
  white-space: nowrap;
}
.csm-empty {
  padding: 12px 8px;
  color: var(--color-text-faint);
  font-size: var(--text-sm);
}
.csm-sha {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
</style>
