import { onBeforeUnmount, ref, watch } from 'vue';

export function useAutosave(options: {
  source: () => string | undefined;
  save: (text: string) => Promise<unknown>;
  accept?: (text: string) => boolean;
  delay?: number;
}) {
  const text = ref(options.source() ?? '');
  const failed = ref(false);
  let wanted: string | undefined;
  let focused = false;
  let composing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  function adopt(): void {
    if (focused || running !== undefined || wanted !== undefined) return;
    text.value = options.source() ?? '';
  }

  async function run(): Promise<void> {
    while (wanted !== undefined) {
      const next = wanted;
      wanted = undefined;
      if (options.accept?.(next) === false || next === options.source()) continue;
      try {
        await options.save(next);
        failed.value = false;
      } catch {
        wanted ??= next;
        failed.value = true;
        return;
      }
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    running ??= run().finally(() => {
      running = undefined;
      adopt();
    });
    return running;
  }

  function schedule(): void {
    clearTimeout(timer);
    if (options.delay !== undefined && !composing) timer = setTimeout(() => void flush(), options.delay);
  }

  function input(value: string): void {
    text.value = value;
    wanted = value;
    schedule();
  }

  function focus(): void {
    focused = true;
  }

  function blur(): void {
    focused = false;
    void flush();
  }

  function compositionstart(): void {
    composing = true;
    clearTimeout(timer);
  }

  function compositionend(): void {
    composing = false;
    if (wanted !== undefined) schedule();
  }

  watch(options.source, adopt);
  onBeforeUnmount(() => void flush());

  return { text, failed, input, focus, blur, flush, compositionstart, compositionend };
}
