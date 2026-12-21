import { onScopeDispose, ref } from 'vue';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';

export type CopyFeedback = 'idle' | 'copied' | 'failed';

const FEEDBACK_MS = 1500;

export function useCopyFeedback(onSettled?: () => void) {
  const state = ref<CopyFeedback>('idle');
  let timer: ReturnType<typeof setTimeout> | null = null;
  let revision = 0;

  function reset(): void {
    revision += 1;
    if (timer) clearTimeout(timer);
    timer = null;
    state.value = 'idle';
  }

  async function copy(text: string): Promise<void> {
    reset();
    const current = revision;
    const ok = await copyTextToClipboard(text);
    if (current !== revision) return;
    state.value = ok ? 'copied' : 'failed';
    timer = setTimeout(() => {
      reset();
      onSettled?.();
    }, FEEDBACK_MS);
  }

  onScopeDispose(reset);
  return { state, copy, reset };
}
