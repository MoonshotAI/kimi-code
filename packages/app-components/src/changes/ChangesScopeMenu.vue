<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitCommitSummary, GitRefSummary } from '@moonshot-ai/app-core/api';
import type { ChangesPanelScope } from '@moonshot-ai/app-client/stores';
import { Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';

export interface ScopeMenuCounts {
  turn: number;
  uncommitted: number;
  staged: number;
  unstaged: number;
  branch: number;
}

const props = defineProps<{
  mode: 'scope' | 'base';
  scope: ChangesPanelScope;
  commitSha: string | null;
  baseRef: string | null;
  branchName: string;
  defaultBranch?: string;
  counts: ScopeMenuCounts;
  commits: readonly GitCommitSummary[];
  refs: readonly GitRefSummary[];
  anchorRect: { left: number; top: number; bottom: number; right: number };
  boundaryRect: { left: number; top: number; width: number; height: number };
}>();

const emit = defineEmits<{
  selectScope: [scope: ChangesPanelScope];
  selectCommit: [sha: string];
  selectBase: [ref: string];
  close: [];
}>();

const { t } = useI18n();
const subView = ref<'root' | 'commits'>('root');
const query = ref('');
const searchInput = ref<HTMLInputElement>();

watch(
  () => props.mode,
  () => {
    subView.value = 'root';
    query.value = '';
  },
  { immediate: true },
);

async function openCommits(): Promise<void> {
  subView.value = 'commits';
  query.value = '';
  await nextTick();
  searchInput.value?.focus();
}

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

function formatCount(n: number): string {
  return n > 0 ? t(n === 1 ? 'diff.fileCountOne' : 'diff.fileCountOther', { number: n }) : t('diff.none');
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (subView.value === 'commits') {
    const first = filteredCommits.value[0];
    if (first) emit('selectCommit', first.sha);
  } else {
    const first = baseOptions.value[0] ?? typedRef.value;
    if (first) emit('selectBase', first);
  }
}

const menuStyle = computed(() => {
  const left = Math.max(8, Math.min(props.anchorRect.left - props.boundaryRect.left, props.boundaryRect.width - 280));
  const top = props.anchorRect.bottom - props.boundaryRect.top + 4;
  return { left: `${left}px`, top: `${top}px`, width: 'min(320px, calc(100% - 16px))' };
});
</script>

<template>
  <Menu class="csm" :style="menuStyle" @click.stop>
    <template v-if="mode === 'scope' && subView === 'root'">
      <MenuItem :active="scope === 'turn'" @click="emit('selectScope', 'turn')">
        <span class="csm-label">{{ t('diff.scopeTurn') }}<small>{{ t('diff.scopeTurnDesc') }}</small></span>
        <span class="csm-right">{{ formatCount(counts.turn) }}</span>
      </MenuItem>
      <div class="csm-sep" />
      <MenuItem :active="scope === 'uncommitted'" @click="emit('selectScope', 'uncommitted')">
        <span class="csm-label">{{ t('diff.scopeUncommitted') }}<small>{{ t('diff.scopeUncommittedDesc') }}</small></span>
        <span class="csm-right">{{ formatCount(counts.uncommitted) }}</span>
      </MenuItem>
      <MenuItem :active="scope === 'staged'" @click="emit('selectScope', 'staged')">
        <span class="csm-label">{{ t('diff.scopeStaged') }}<small>{{ t('diff.scopeStagedDesc') }}</small></span>
        <span class="csm-right">{{ formatCount(counts.staged) }}</span>
      </MenuItem>
      <MenuItem :active="scope === 'unstaged'" @click="emit('selectScope', 'unstaged')">
        <span class="csm-label">{{ t('diff.scopeUnstaged') }}<small>{{ t('diff.scopeUnstagedDesc') }}</small></span>
        <span class="csm-right">{{ formatCount(counts.unstaged) }}</span>
      </MenuItem>
      <div class="csm-sep" />
      <MenuItem :active="scope === 'commit'" @click="openCommits">
        <span class="csm-label">{{ t('diff.scopeCommit') }}…<small>{{ t('diff.showOneCommit') }}</small></span>
        <span class="csm-right">›</span>
      </MenuItem>
      <MenuItem :active="scope === 'branch'" @click="emit('selectScope', 'branch')">
        <span class="csm-label">{{ t('diff.scopeBranch') }}<small>{{ t('diff.scopeBranchDesc') }}</small></span>
        <span class="csm-right">{{ formatCount(counts.branch) }}</span>
      </MenuItem>
    </template>

    <template v-else-if="mode === 'scope'">
      <MenuItem @click="subView = 'root'">
        <Icon name="chevron-left" size="sm" />
        <span class="csm-label"><b>{{ t('diff.pickCommit') }}</b></span>
      </MenuItem>
      <input
        ref="searchInput"
        v-model="query"
        class="csm-search"
        :placeholder="t('diff.searchCommits')"
        :aria-label="t('diff.searchCommits')"
        autocomplete="off"
        @keydown="onSearchKeydown"
      />
      <div class="csm-list">
        <div v-if="filteredCommits.length === 0" class="csm-empty">{{ t('diff.noCommits') }}</div>
        <MenuItem v-for="commit in filteredCommits" :key="commit.sha" :active="scope === 'commit' && commitSha === commit.sha" @click="emit('selectCommit', commit.sha)">
          <span class="csm-label">
            <span class="csm-sha">{{ commit.shortSha }}</span>
            <span v-if="commit.local" class="csm-tag">{{ t('diff.thisBranch') }}</span>
            <small>{{ commit.subject }}</small>
          </span>
        </MenuItem>
      </div>
    </template>

    <template v-else>
      <input
        ref="searchInput"
        v-model="query"
        class="csm-search"
        :placeholder="t('diff.searchBase')"
        :aria-label="t('diff.searchBase')"
        autocomplete="off"
        @keydown="onSearchKeydown"
      />
      <div class="csm-list">
        <MenuItem v-for="name in baseOptions" :key="name" :active="baseRef === name" @click="emit('selectBase', name)">
          <span class="csm-label">
            {{ name }}
            <span v-if="name === defaultBranch" class="csm-tag">{{ t('diff.defaultBranch') }}</span>
          </span>
        </MenuItem>
        <MenuItem v-if="typedRef" @click="emit('selectBase', typedRef)">
          <Icon name="git-branch-cloud" size="sm" />
          <span class="csm-label">{{ t('diff.compareWith', { ref: typedRef }) }}</span>
        </MenuItem>
      </div>
    </template>
  </Menu>
</template>

<style scoped>
.csm {
  position: absolute;
  z-index: 40;
  max-height: 70%;
  overflow: hidden;
}
.csm-label {
  flex: 1;
  min-width: 0;
}
.csm-label small {
  display: block;
  color: var(--color-text-muted);
  font-size: 11.5px;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.csm-right {
  font-size: 11.5px;
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.csm-sep {
  height: 1px;
  background: var(--color-line);
  margin: 5px 4px;
}
.csm-search {
  width: 100%;
  height: 30px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  padding: 0 8px;
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  outline: none;
  margin: 4px 0 6px;
}
.csm-search:focus {
  border-color: var(--color-accent);
}
.csm-list {
  max-height: 280px;
  overflow: auto;
}
.csm-empty {
  padding: 12px 8px;
  color: var(--color-text-faint);
  font-size: var(--text-sm);
}
.csm-sha {
  font-family: var(--font-mono);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
}
.csm-tag {
  font-size: 10px;
  color: var(--color-link);
  background: var(--color-accent-soft);
  padding: 0 5px;
  border-radius: var(--radius-xs);
  margin-left: 6px;
}
</style>
