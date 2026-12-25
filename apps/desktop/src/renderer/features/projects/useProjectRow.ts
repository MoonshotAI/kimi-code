import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '../../core/api';
import { basename, nativePath } from '../../core/lib';
import { isImeKeyEvent } from '../../ui';
import { threadTime } from './threadPresentation';

export function useProjectRowMeta(
  project: () => AppProjectSummary,
  waiting: () => number,
  finished: () => number,
  now: () => number,
) {
  const { t, locale } = useI18n();
  const archivedAt = computed(() => project().archivedAt);
  const folder = computed(() => nativePath(project().workspacePath ?? ''));
  const folderName = computed(() => basename(folder.value));
  const working = computed(() => (project().threadCounts?.working ?? 0) + (project().threadCounts?.queued ?? 0));
  const news = computed(() => {
    const n = waiting();
    if (n > 0) return t('projects.page.waiting', { n }, n);
    const done = finished();
    return done > 0 ? t('projects.page.finished', { n: done }, done) : '';
  });
  const workingText = computed(() => (working.value > 0 ? t('projects.page.working', { n: working.value }, working.value) : ''));
  const time = computed(() => threadTime(t, locale.value, project().lastActivityAt, now()));
  return { archivedAt, folder, folderName, working, news, workingText, time };
}

export function useProjectRename(
  renaming: () => boolean,
  name: () => string,
  commit: (name: string | null) => void,
) {
  const input = ref<HTMLInputElement | null>(null);
  const renameValue = ref('');

  watch(renaming, async (on) => {
    if (!on) return;
    renameValue.value = name();
    await nextTick();
    input.value?.focus();
    input.value?.select();
  }, { immediate: true });

  function finishRename(save: boolean): void {
    if (!renaming()) return;
    const next = renameValue.value.trim();
    commit(save && next !== '' && next !== name() ? next : null);
  }

  function onRenameEnter(event: KeyboardEvent): void {
    if (!isImeKeyEvent(event)) finishRename(true);
  }

  return { input, renameValue, finishRename, onRenameEnter };
}
