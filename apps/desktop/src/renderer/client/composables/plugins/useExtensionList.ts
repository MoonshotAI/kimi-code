import { reactive, ref, shallowRef } from 'vue';
import { isDaemonApiError, isDaemonNetworkError } from '../../../core/api';

export type ExtensionListErrorKind = 'network' | 'other';

export function extensionListErrorMessage(error: unknown): string {
  if (isDaemonApiError(error)) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export function extensionListErrorKind(error: unknown): ExtensionListErrorKind {
  if (isDaemonNetworkError(error)) return 'network';
  if (
    isDaemonApiError(error) &&
    typeof error.details === 'object' &&
    error.details !== null &&
    (error.details as { reason?: unknown }).reason === 'network'
  ) {
    return 'network';
  }
  return 'other';
}

export function useExtensionList<T>() {
  const entries = shallowRef<T[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const error = ref<string | null>(null);
  const errorKind = ref<ExtensionListErrorKind | null>(null);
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
    errorKind.value = null;
    try {
      const items = await load();
      if (current !== generation) return;
      entries.value = [...items];
      loaded.value = true;
      onLoaded?.(items);
    } catch (err) {
      if (current !== generation) return;
      error.value = extensionListErrorMessage(err);
      errorKind.value = extensionListErrorKind(err);
      onError?.();
    } finally {
      if (current === generation) loading.value = false;
    }
  }

  return { entries, loading, loaded, error, errorKind, busy, rowErrors, runRefresh };
}
