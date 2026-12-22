<script setup lang="ts">
import { computed, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitCommitSummary } from '@moonshot-ai/app-core/api';
import { Badge, Icon, IconButton } from '@moonshot-ai/app-ui';
import { useCopyFeedback } from '../composables/useCopyFeedback';
import { useSlide } from './changesMotion';

const props = defineProps<{
  commit: GitCommitSummary;
  repoUrl?: string;
}>();

const emit = defineEmits<{
  selectCommit: [sha: string];
}>();

const { t, locale } = useI18n();
const expanded = defineModel<boolean>('expanded', { default: false });
const body = computed(() => props.commit.body.trim());
const parentSha = computed(() => props.commit.parents[0]);

const dateText = computed(() => {
  const date = new Date(props.commit.date);
  if (Number.isNaN(date.getTime())) return props.commit.date;
  return date.toLocaleString(locale.value === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
});

const commitUrl = computed(() =>
  props.repoUrl ? `${props.repoUrl.replace(/\/$/, '')}/commit/${props.commit.sha}` : null,
);

const { state: shaCopy, copy: copyText, reset: resetCopy } = useCopyFeedback();
watch(() => props.commit.sha, resetCopy);
const copyShaLabel = computed(() => {
  if (shaCopy.value === 'copied') return t('diff.copied');
  return shaCopy.value === 'failed' ? t('sidebar.copyFailed') : t('diff.copySha');
});

const subjectId = useId();
const bodySlide = useSlide({ kind: 'height', fade: true });

function onHeadClick(event: MouseEvent): void {
  const onButton = (event.target as Element).closest('button') !== null;
  if (!onButton && window.getSelection()?.isCollapsed === false) return;
  expanded.value = !expanded.value;
}

function openCommit(): void {
  if (commitUrl.value) window.open(commitUrl.value, '_blank', 'noopener');
}
</script>

<template>
  <section class="ccm" :class="{ 'is-open': expanded }">
    <div class="ccm-head" @click="onHeadClick">
      <button
        type="button"
        class="ccm-chev"
        :aria-expanded="expanded"
        :aria-labelledby="subjectId"
        :data-tip="expanded ? t('diff.collapseCommit') : t('diff.expandCommit')"
      >
        <Icon name="chevron-right" size="sm" />
      </button>
      <span :id="subjectId" class="ccm-subj cp-text" :data-tip="commit.subject" data-tip-when="cut">{{ commit.subject }}</span>
      <Badge v-if="commit.local" size="sm" variant="info">{{ t('diff.notPushed') }}</Badge>
    </div>
    <Transition v-bind="bodySlide">
      <div v-if="expanded && body" class="ccm-body cp-text">{{ body }}</div>
    </Transition>
    <div class="ccm-sub">
      <span>{{ commit.author }}<template v-if="expanded && commit.email"> &lt;{{ commit.email }}&gt;</template></span>
      <span class="ccm-sha">
        <span class="ccm-hx cp-text">{{ expanded ? commit.sha : commit.shortSha }}</span>
        <IconButton v-if="expanded" class="ccm-copy" size="xs" :label="copyShaLabel" :tooltip="copyShaLabel" @click="copyText(commit.sha)">
          <Icon :name="shaCopy === 'copied' ? 'check' : 'copy'" size="sm" />
        </IconButton>
        <span v-if="expanded && shaCopy !== 'idle'" class="ccm-copied" role="status">{{ copyShaLabel }}</span>
        <IconButton v-if="expanded && commitUrl" size="xs" :label="t('diff.openCommit')" :tooltip="t('diff.openCommit')" @click="openCommit">
          <Icon name="arrow-up-right" size="sm" />
        </IconButton>
      </span>
      <span>{{ dateText }}</span>
      <template v-if="expanded && parentSha">
        <span class="ccm-parent">
          {{ t('diff.parentCommit') }}
          <button type="button" class="ccm-link" @click="emit('selectCommit', parentSha)">{{ parentSha.slice(0, 7) }}</button>
        </span>
      </template>
    </div>
  </section>
</template>

<style scoped>
.ccm {
  margin: 0 var(--space-3) var(--space-3);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-lg);
  padding: 8px 10px;
  background: var(--color-bg);
}
.ccm-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  cursor: pointer;
}
.ccm-chev {
  display: grid;
  place-items: center;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  cursor: pointer;
  color: var(--color-text-faint);
  flex: none;
}
.ccm-chev :deep(svg) {
  transition: transform var(--duration-fast) var(--ease-out);
}
.ccm.is-open .ccm-chev :deep(svg) {
  transform: rotate(90deg);
}
.ccm-subj {
  flex: 1;
  min-width: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ccm.is-open .ccm-subj {
  white-space: normal;
}
.ccm-body {
  margin: 6px 0 6px 22px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: min(320px, 40vh);
  overflow: auto;
}
.ccm-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px var(--space-3);
  margin: 3px 0 0 20px;
  overflow-x: clip;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  min-width: 0;
}
.ccm-sub > * {
  position: relative;
}
.ccm-sub > *::before {
  content: '·';
  position: absolute;
  left: calc(-1 * var(--space-3));
  width: var(--space-3);
  text-align: center;
  color: var(--color-text-quaternary);
}
.ccm-sha {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}
.ccm-hx {
  font-family: var(--font-mono);
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
}
.ccm-copied {
  white-space: nowrap;
}
.ccm-link {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--color-link);
  font: inherit;
  font-family: var(--font-mono);
  cursor: pointer;
}
.ccm-link:hover {
  text-decoration: underline;
}
</style>
