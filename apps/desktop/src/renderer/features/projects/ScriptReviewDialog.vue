<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Spinner } from '../../ui';
import type { AppProjectScriptKind, AppProjectScriptState } from '../../core/api';
import { buildDiffLines, splitLines } from '../../core/client';
import type { DiffViewLine } from '../../core/client/types';
import { projectWorktreesStore } from '../../client/stores';
import { dateText, dayText, pathText, timeText } from './settings/format';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string; kind: AppProjectScriptKind }>();
const emit = defineEmits<{ close: []; done: [] }>();

const { t, locale } = useI18n();
const store = projectWorktreesStore();
const shown = ref<AppProjectScriptState>();
const newer = ref(false);
const loading = ref(true);
const working = ref<'use' | 'keep' | null>(null);
const problem = ref('');

const latest = computed(() => store.scriptsById[props.projectId]?.find((script) => script.kind === props.kind));
const reviewable = computed(() => shown.value?.status === 'needs_review');

const before = computed(() => shown.value?.approvedContent ?? '');
const after = computed(() => shown.value?.content ?? '');
const lines = computed<DiffViewLine[]>(
  () =>
    buildDiffLines(before.value, after.value) ?? [
      ...splitLines(before.value).map((text, index): DiffViewLine => ({ type: 'del', text, oldNo: index + 1 })),
      ...splitLines(after.value).map((text, index): DiffViewLine => ({ type: 'add', text, newNo: index + 1 })),
    ],
);
const removed = computed(() => lines.value.filter((line) => line.type === 'del').length);
const added = computed(() => lines.value.filter((line) => line.type === 'add').length);
const changedWhen = computed(() => {
  const at = shown.value?.changedAt;
  if (at === undefined) return undefined;
  const day = dayText(at, locale.value, t);
  const inSentence = [t('projectSettings.day.today'), t('projectSettings.day.yesterday')].includes(day) ? day.toLowerCase() : day;
  return { day: inSentence, time: timeText(at, locale.value) };
});

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showLatest(): void {
  shown.value = latest.value === undefined ? undefined : { ...latest.value };
}

async function shownIsLatest(): Promise<boolean> {
  await projectWorktreeActions().loadScripts(props.projectId);
  if (latest.value?.sha256 === shown.value?.sha256) return true;
  showLatest();
  newer.value = true;
  return false;
}

async function run(what: 'use' | 'keep', work: (state: AppProjectScriptState) => Promise<unknown>): Promise<void> {
  const state = shown.value;
  if (state === undefined || working.value !== null) return;
  working.value = what;
  problem.value = '';
  try {
    if (!(await shownIsLatest())) return;
    await work(state);
    emit('done');
    emit('close');
  } catch (error) {
    if (await shownIsLatest().catch(() => true)) problem.value = t('projectWorktrees.review.failed', { detail: detailOf(error) });
  } finally {
    working.value = null;
  }
}

function use(): Promise<void> {
  return run('use', (state) => projectWorktreeActions().approveScript(props.projectId, props.kind, state.sha256!));
}

function keep(): Promise<void> {
  return run('keep', (state) => projectWorktreeActions().saveScript(props.projectId, props.kind, state.approvedContent!));
}

onMounted(async () => {
  try {
    await projectWorktreeActions().loadScripts(props.projectId);
  } catch (error) {
    problem.value = t('projectWorktrees.review.failed', { detail: detailOf(error) });
  } finally {
    showLatest();
    loading.value = false;
  }
});
</script>

<template>
  <Dialog
    :open="true"
    :title="t(`projectWorktrees.review.${kind}Title`)"
    size="lg"
    panel-class="project-script-review"
    :close-on-esc="working === null"
    :close-on-overlay="working === null"
    initial-focus="[data-action='keep']"
    @close="emit('close')"
  >
    <p v-if="loading" class="ps-para is-muted busy"><Spinner size="sm" />{{ t('projectWorktrees.loading') }}</p>
    <p v-else-if="!reviewable" class="ps-para is-muted">{{ t('projectWorktrees.review.gone') }}</p>
    <template v-else-if="shown">
      <p v-if="newer" class="ps-para newer" role="alert">{{ t('projectWorktrees.review.changedAgain') }}</p>
      <p v-if="shown.changedBy" class="ps-para">
        {{ changedWhen ? t('projectWorktrees.review.changedBy', changedWhen) : t('projectWorktrees.review.changedByUndated') }}
        <b>{{ shown.changedBy.title }}</b>
      </p>
      <p v-else-if="changedWhen" class="ps-para">{{ t('projectWorktrees.review.changedAt', changedWhen) }}</p>
      <div class="diff ps-gap" role="table" :aria-label="t('projectWorktrees.review.changes')">
        <div class="diff-head">
          <span class="path" :data-hint="shown.path">{{ pathText(shown.path) }}</span>
          <span><b>−</b> {{ t('projectWorktrees.review.removed', { n: removed }) }}</span>
          <span><b>+</b> {{ t('projectWorktrees.review.added', { n: added }) }}</span>
        </div>
        <div v-for="(line, position) in lines" :key="position" class="line" :class="`is-${line.type}`" role="row">
          <i>{{ line.oldNo }}</i><i>{{ line.newNo }}</i>
          <b>{{ line.type === 'add' ? '+' : line.type === 'del' ? '−' : '' }}</b>
          <span>{{ line.text }}</span>
        </div>
        <div v-if="after === ''" class="empty">{{ t('projectWorktrees.review.noChanges') }}</div>
        <div v-else-if="added === 0 && removed === 0" class="empty">{{ t('projectWorktrees.review.noEol') }}</div>
      </div>
      <p class="ps-para is-muted">
        {{ shown.approvedAt ? t('projectWorktrees.review.until', { date: dateText(shown.approvedAt, locale) }) : t('projectWorktrees.review.first') }}
      </p>
    </template>
    <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    <template #foot>
      <Button
        v-if="reviewable && shown?.approvedContent !== undefined"
        variant="secondary"
        data-action="keep"
        :disabled="working === 'use'"
        :loading="working === 'keep'"
        @click="keep"
      >
        {{ t('projectWorktrees.review.keepOld') }}
      </Button>
      <Button v-else variant="secondary" data-action="keep" :disabled="working !== null" @click="emit('close')">
        {{ t('projectWorktrees.review.notNow') }}
      </Button>
      <Button
        data-action="use"
        :disabled="!reviewable || shown?.sha256 === undefined || working === 'keep'"
        :loading="working === 'use'"
        @click="use"
      >
        {{ t('projectWorktrees.review.use') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.busy { display: flex; align-items: center; gap: var(--space-2); }
.newer { color: var(--color-warning); }
.ps-para b { font-weight: var(--weight-medium); }
.diff { overflow: hidden; border: var(--p-hairline) solid var(--color-line); border-radius: 10px; font-family: var(--font-mono); font-variant-ligatures: none; font-size: 12px; }
.diff-head { display: flex; align-items: center; gap: 14px; height: 34px; padding: 0 14px; border-bottom: var(--p-hairline) solid var(--color-line); color: var(--color-text-muted); }
.diff-head > span { flex: none; }
.diff-head > .path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.diff-head b { color: var(--color-text); }
.line { display: grid; grid-template-columns: 34px 34px 24px minmax(0, 1fr); min-height: 23px; line-height: 23px; }
.line i { font-style: normal; text-align: right; color: var(--color-text-faint); user-select: none; }
.line b { text-align: center; font-weight: var(--weight-semibold); user-select: none; }
.line span { padding-right: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.is-add { background: var(--color-diff-add-bg); }
.is-add span { font-weight: var(--weight-medium); }
.is-del { background: var(--color-diff-del-bg); }
.is-del span { color: var(--color-text-muted); }
.empty { padding: 6px 14px; color: var(--color-text-muted); }
.problem { margin-top: var(--space-3); }
</style>

<style>
.ui-dialog.project-script-review { width: min(720px, 100%); }
</style>
