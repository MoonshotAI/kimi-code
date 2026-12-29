<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitStatusEntry } from '../../core/api';
import type { ChangesPanelScope } from '../../client/stores';
import { Badge, Icon, Tooltip } from '../../ui';
import FileTreeRootSelect from '../FileTreeRootSelect.vue';
import { useIsMobile, type ChangeFileSummary } from '../../client/composables';

const props = defineProps<{
  scope: ChangesPanelScope;
  commitSha: string | null;
  baseRef: string | null;
  baseMissing?: boolean;
  files: ChangeFileSummary[];
  gitStatus: GitStatusEntry | null;
  loading?: boolean;
  unread?: boolean;
  roots: readonly string[];
  cwd?: string;
  root?: string;
}>();

const emit = defineEmits<{
  openScopeMenu: [event: MouseEvent];
  openBaseMenu: [event: MouseEvent];
  selectRoot: [root: string];
  openPullRequest: [url: string];
}>();

const { t } = useI18n();
const isMobile = useIsMobile();

const scopeLabel = computed(() => {
  if (props.scope === 'commit') {
    const commit = props.gitStatus?.commits?.find((c) => c.sha === props.commitSha);
    return `${t('diff.scopeCommit')} ${(commit?.shortSha ?? props.commitSha ?? '').slice(0, 7)}`.trim();
  }
  const keys: Record<ChangesPanelScope, string> = {
    turn: 'diff.scopeTurn',
    uncommitted: 'diff.scopeUncommitted',
    staged: 'diff.scopeStaged',
    unstaged: 'diff.scopeUnstaged',
    commit: 'diff.scopeCommit',
    branch: 'diff.scopeBranch',
  };
  return t(keys[props.scope]);
});

const fileCountLabel = computed(() =>
  t(props.files.length === 1 ? 'diff.fileCountOne' : 'diff.fileCountOther', { number: props.files.length }),
);

const totals = computed(() => {
  let additions = 0;
  let deletions = 0;
  let missing = 0;
  for (const file of props.files) {
    if (file.additions === null || file.deletions === null) {
      missing += 1;
      continue;
    }
    additions += file.additions;
    deletions += file.deletions;
  }
  return {
    additions,
    deletions,
    pending: missing > 0 && props.loading,
    known: props.files.length === 0 || missing < props.files.length,
  };
});

const effectiveBase = computed(() => props.baseRef ?? props.gitStatus?.defaultBranch ?? 'main');

const operationLabel = computed(() => {
  const op = props.gitStatus?.operation;
  if (!op) return null;
  switch (op.kind) {
    case 'rebase':
      return op.step && op.total ? t('diff.rebasing', { step: op.step, total: op.total }) : t('diff.rebasing', { step: '…', total: '…' });
    case 'merge':
      return t('diff.mergeConflicts');
    case 'cherry-pick':
      return t('diff.cherryPicking');
    case 'revert':
      return t('diff.reverting');
    case 'bisect':
      return t('diff.bisecting');
  }
});

const branchTip = computed(() => {
  const g = props.gitStatus;
  if (!g) return '';
  if (g.detached) return 'HEAD';
  if (!g.upstream) return t('diff.noUpstream');
  if (g.ahead > 0 || g.behind > 0) return t('diff.comparedWithUpstream', { upstream: g.upstream });
  return t('diff.upToDate', { upstream: g.upstream });
});

const prInfo = computed(() => {
  const g = props.gitStatus;
  if (!g || g.detached || g.operation || !g.upstream || g.branch === g.defaultBranch || g.branch === 'main') return null;
  if (g.pullRequest) return { kind: 'found' as const, pr: g.pullRequest };
  if (g.pullRequestStatus === 'unavailable') return { kind: 'unavailable' as const };
  return null;
});

const prStateLabel = computed(() => {
  const info = prInfo.value;
  if (!info) return '';
  if (info.kind === 'unavailable') return t('diff.prUnavailable');
  const state = info.pr.state;
  if (state === 'draft') return t('diff.prDraft');
  if (state === 'merged') return t('diff.prMerged');
  if (state === 'closed') return t('diff.prClosed');
  return t('diff.prOpen');
});
</script>

<template>
  <div class="chdr" :class="{ 'is-mobile': isMobile }">
    <div class="chdr-main">
      <FileTreeRootSelect
        v-if="roots.length > 1 && (root ?? cwd)"
        class="chdr-root dv-root-select"
        panel-tips
        :roots="roots"
        :root="root ?? cwd!"
        @select="(next) => emit('selectRoot', next)"
      />
      <button type="button" class="chdr-scope" aria-haspopup="menu" @click="emit('openScopeMenu', $event)">
        <b>{{ scopeLabel }}</b>
        <span v-if="!baseMissing && !unread" class="chdr-fc">{{ fileCountLabel }}</span>
        <span v-if="!baseMissing && !unread && (totals.pending || totals.known)" class="chdr-tot">
          <span v-if="totals.pending" class="chdr-wait">{{ t('diff.counting') }}</span>
          <template v-else>
            <span class="chdr-add">+{{ totals.additions.toLocaleString() }}</span>
            <span class="chdr-del">−{{ totals.deletions.toLocaleString() }}</span>
          </template>
        </span>
        <Icon name="chevron-down" size="sm" />
      </button>
      <button
        v-if="scope === 'branch'"
        type="button"
        class="chdr-base"
        aria-haspopup="menu"
        @click="emit('openBaseMenu', $event)"
      >
        <span class="chdr-base-label">{{ t('diff.vs') }}</span>
        <span class="chdr-base-ref">{{ effectiveBase }}</span>
        <Icon name="chevron-down" size="sm" />
      </button>
    </div>

    <div v-if="gitStatus" class="chdr-meta">
      <span v-if="operationLabel" class="chdr-repo is-warn">
        <span class="chdr-branch">
          <Icon name="git-branch-cloud" size="sm" />
          <span class="chdr-bn">{{ gitStatus.branch || gitStatus.head }}</span>
        </span>
        <span class="chdr-op">
          <Icon name="alert-triangle" size="sm" />
          {{ operationLabel }}
        </span>
      </span>
      <Tooltip v-else-if="gitStatus.detached" text="HEAD">
        <span class="chdr-branch">
          <Icon name="git-merge" size="sm" />
          <span class="chdr-bn chdr-sha">{{ gitStatus.head }}</span>
          <Badge size="sm" variant="neutral">{{ t('diff.detached') }}</Badge>
        </span>
      </Tooltip>
      <Tooltip v-else :text="branchTip">
        <span class="chdr-branch">
          <Icon name="git-branch-cloud" size="sm" />
          <span class="chdr-bn">{{ gitStatus.branch }}</span>
          <span v-if="gitStatus.ahead > 0" class="chdr-ahead"><Icon name="arrow-up" size="sm" />{{ gitStatus.ahead }}</span>
          <span v-if="gitStatus.behind > 0" class="chdr-behind"><Icon name="arrow-down" size="sm" />{{ gitStatus.behind }}</span>
          <Badge v-if="!gitStatus.upstream" size="sm" variant="neutral">{{ t('diff.localOnly') }}</Badge>
          <Icon v-else-if="gitStatus.ahead === 0 && gitStatus.behind === 0" class="chdr-ok" name="check" size="sm" />
        </span>
      </Tooltip>

      <Tooltip v-if="prInfo?.kind === 'unavailable'" :text="t('diff.prUnavailableHint')">
        <span class="chdr-pr is-muted">
          <Icon name="git-pull-request" size="sm" />
          <span class="chdr-pr-label">{{ prStateLabel }}</span>
        </span>
      </Tooltip>
      <Tooltip v-else-if="prInfo?.kind === 'found'" :text="t('diff.openPr', { number: prInfo.pr.number })">
        <button
          type="button"
          class="chdr-pr"
          :class="`is-${prInfo.pr.state}`"
          @click="emit('openPullRequest', prInfo.pr.url)"
        >
          <Icon name="git-pull-request" size="sm" />
          <b>#{{ prInfo.pr.number }}</b>
          <span class="chdr-pr-label">{{ prStateLabel }}</span>
        </button>
      </Tooltip>
    </div>
  </div>
</template>

<style scoped>
.chdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px 8px;
}
.chdr-main,
.chdr-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}
.chdr-main {
  flex-wrap: wrap;
}
.chdr-meta {
  flex-wrap: wrap;
}
.chdr.is-mobile {
  justify-content: flex-start;
}
.chdr.is-mobile .chdr-main {
  display: contents;
}
.chdr-main .chdr-root {
  flex: 0 1 auto;
  min-width: 0;
  padding: 0;
  max-width: 150px;
}
.chdr-scope,
.chdr-base {
  height: 30px;
  padding: 0 9px 0 11px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line-strong);
  background: var(--color-bg);
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  white-space: nowrap;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  flex: 0 1 auto;
}
.chdr-scope:hover,
.chdr-base:hover {
  background: var(--color-hover);
}
.chdr-scope b,
.chdr-base-label,
.chdr-scope > svg,
.chdr-base > svg {
  flex: none;
}
.chdr-scope b {
  font-weight: var(--weight-medium);
}
.chdr-fc,
.chdr-base {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.chdr-fc {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 0 1 auto;
}
.chdr-base-ref {
  color: var(--color-text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chdr-tot {
  display: inline-flex;
  gap: 5px;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  flex: none;
  white-space: nowrap;
}
.chdr-add { color: var(--color-diff-add-fg); }
.chdr-del { color: var(--color-diff-del-fg); }
.chdr-wait { color: var(--color-text-faint); }
.chdr-repo {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: var(--p-hairline) solid var(--color-warning-bd);
  background: var(--color-warning-soft);
  border-radius: var(--radius-md);
  padding-right: 8px;
  min-width: 0;
}
.chdr-repo .chdr-branch {
  background: transparent;
}
.chdr-op {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-warning);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  white-space: nowrap;
}
.chdr-branch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  max-width: 260px;
  min-width: 0;
}
.chdr-bn {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.chdr-sha {
  font-family: var(--font-mono);
  color: var(--color-text);
}
.chdr-ahead {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  color: var(--color-link);
  font-weight: var(--weight-medium);
  flex: none;
}
.chdr-behind {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  color: var(--color-warning);
  font-weight: var(--weight-medium);
  flex: none;
}
.chdr-ok {
  color: var(--color-success);
  flex: none;
}
.chdr-pr {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-xs);
  white-space: nowrap;
}
button.chdr-pr {
  cursor: pointer;
}
button.chdr-pr:hover {
  background: var(--color-hover);
}
.chdr-pr b {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.chdr-pr.is-open :deep(svg),
.chdr-pr.is-open b { color: var(--color-pr-open); }
.chdr-pr.is-merged :deep(svg),
.chdr-pr.is-merged b { color: var(--color-done); }
.chdr-pr.is-closed :deep(svg),
.chdr-pr.is-closed b { color: var(--color-danger); }
.chdr-pr.is-muted {
  color: var(--color-text-faint);
}
.chdr-pr-label {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
