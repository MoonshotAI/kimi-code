import { computed, ref, watch } from 'vue';
import { clearDraft, draftOf, useDraftText } from './settings/drafts';

export function useSharedText<Target>(options: {
  target: () => Target;
  key: (target: Target) => string;
  current: () => string;
  refresh: (target: Target) => Promise<string>;
  save: (target: Target, text: string) => Promise<unknown>;
}) {
  let target = options.target();
  const read = ref<string>();
  const keptOver = ref<string>();
  const key = (): string => options.key(options.target());
  const theirs = computed(() => read.value ?? options.current());

  watch([key, options.current], () => {
    read.value = undefined;
  });
  watch(key, () => {
    keptOver.value = undefined;
  });

  const draft = useDraftText({
    key,
    current: () => theirs.value,
    refresh: async () => {
      const asked = target;
      const latest = await options.refresh(asked);
      if (options.key(asked) === key()) read.value = latest;
      return latest;
    },
    save: (text) => options.save(target, text),
  });

  const undecided = computed(() => draft.conflict.value && keptOver.value !== theirs.value);

  function discard(): void {
    clearDraft(key());
    keptOver.value = undefined;
  }

  function keepMine(): void {
    keptOver.value = theirs.value;
  }

  async function save(): Promise<boolean> {
    if (undecided.value || draft.saving.value) return false;
    if (draftOf(key()) === undefined) return true;
    target = options.target();
    return draft.save();
  }

  return { ...draft, theirs, undecided, discard, keepMine, save };
}
