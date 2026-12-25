import { ref, toValue, type MaybeRefOrGetter } from 'vue';
import type { AppWorktreeLossCheck } from '../../../core/api';
import { sameLoss } from './worktreeView';
import { projectWorktreeActions } from '../../../client/composables/projectWorktreeActions';

const BATCH = 256;

export function useLossChecks(projectId: MaybeRefOrGetter<string>) {
  const checks = ref<Record<string, AppWorktreeLossCheck>>({});
  const loading = ref(false);
  const failure = ref<unknown>(null);
  const changed = ref(false);

  async function inspect(ids: readonly string[]): Promise<Record<string, AppWorktreeLossCheck>> {
    const found: Record<string, AppWorktreeLossCheck> = {};
    for (let start = 0; start < ids.length; start += BATCH) {
      const batch = await projectWorktreeActions().inspect(toValue(projectId), ids.slice(start, start + BATCH));
      for (const check of batch) found[check.worktreeId] = check;
    }
    return found;
  }

  async function load(ids: readonly string[]): Promise<void> {
    loading.value = true;
    failure.value = null;
    try {
      checks.value = await inspect(ids);
    } catch (error) {
      failure.value = error;
    } finally {
      loading.value = false;
    }
  }

  async function stillTrue(ids: readonly string[]): Promise<boolean> {
    changed.value = false;
    const shown = checks.value;
    const now = await inspect(ids);
    const same = ids.every((id) => {
      const before = shown[id];
      const after = now[id];
      return before !== undefined && after !== undefined && sameLoss(before, after);
    });
    if (!same) {
      checks.value = { ...shown, ...now };
      changed.value = true;
    }
    return same;
  }

  return { checks, loading, failure, changed, load, stillTrue };
}
