<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GitCommitSummary } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { Icon, IconButton, Tooltip } from '@moonshot-ai/app-ui';

const props = defineProps<{
  commit: GitCommitSummary;
  repoUrl?: string;
}>();

const emit = defineEmits<{
  selectCommit: [sha: string];
  notify: [message: string];
}>();

const { t, locale } = useI18n();
const expanded = ref(false);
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

async function copySha(): Promise<void> {
  await copyTextToClipboard(props.commit.sha);
  emit('notify', t('diff.copiedSha'));
}

function openCommit(): void {
  if (commitUrl.value) window.open(commitUrl.value, '_blank', 'noopener');
}
</script>

<template>
  <section class="ccm" :class="{ 'is-open': expanded }">
    <button
      type="button"
      class="ccm-head"
      :aria-expanded="expanded"
      :title="expanded ? t('diff.collapseCommit') : t('diff.expandCommit')"
      @click="expanded = !expanded"
    >
      <span class="ccm-chev"><Icon name="chevron-right" size="sm" /></span>
      <span class="ccm-subj">{{ commit.subject }}</span>
      <span v-if="commit.local" class="ccm-tag">{{ t('diff.notPushed') }}</span>
    </button>
    <div v-if="expanded && body" class="ccm-body">{{ body }}</div>
    <div class="ccm-sub">
      <span>{{ commit.author }}<template v-if="expanded && commit.email"> &lt;{{ commit.email }}&gt;</template></span>
      <span class="ccm-dot">·</span>
      <span class="ccm-sha">
        <span class="ccm-hx">{{ expanded ? commit.sha : commit.shortSha }}</span>
        <Tooltip v-if="expanded" :text="t('diff.copySha')">
          <IconButton size="sm" :label="t('diff.copySha')" @click="copySha">
            <Icon name="copy" size="sm" />
          </IconButton>
        </Tooltip>
        <Tooltip v-if="expanded && commitUrl" :text="t('diff.openCommit')">
          <IconButton size="sm" :label="t('diff.openCommit')" @click="openCommit">
            <Icon name="arrow-up-right" size="sm" />
          </IconButton>
        </Tooltip>
      </span>
      <span class="ccm-dot">·</span>
      <span>{{ dateText }}</span>
      <template v-if="expanded && parentSha">
        <span class="ccm-dot">·</span>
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
  margin: 10px 12px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  padding: 8px 10px;
  background: var(--color-bg);
}
.ccm-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  padding: 0;
  cursor: pointer;
}
.ccm-chev {
  display: grid;
  place-items: center;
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
.ccm-tag {
  font-size: 10px;
  color: var(--color-link);
  background: var(--color-accent-soft);
  padding: 0 5px;
  border-radius: var(--radius-xs);
  flex: none;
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
  gap: 2px 6px;
  margin-top: 3px;
  padding-left: 20px;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  min-width: 0;
}
.ccm-dot {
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
