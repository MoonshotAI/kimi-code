import { reactive, ref, shallowRef } from 'vue';
import { isDaemonApiError } from '@moonshot-ai/app-core/api';

export function extensionListErrorMessage(error: unknown): string {
  if (isDaemonApiError(error)) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export function useExtensionList<T>() {
  const entries = shallowRef<T[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const error = ref<string | null>(null);
  const busy = reactive<Record<string, boolean>>({});
  const rowErrors = reactive<Record<string, string | undefined>>({});
  let generation = 0;

  async function runRefresh(
    load: () => Promise<readonly T[]>,
    onLoaded?: (items: readonly T[]) => void,
    onError?: () => void,
  ): Promise<void> {
    const current = ++generation;
    loading.value = true;
    error.value = null;
    try {
      const items = await load();
      if (current !== generation) return;
      entries.value = [...items];
      loaded.value = true;
      onLoaded?.(items);
    } catch (err) {
      if (current !== generation) return;
      error.value = extensionListErrorMessage(err);
      onError?.();
    } finally {
      if (current === generation) loading.value = false;
    }
  }

  return { entries, loading, loaded, error, busy, rowErrors, runRefresh };
}
