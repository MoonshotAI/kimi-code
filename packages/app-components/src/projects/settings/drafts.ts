import { computed, reactive, ref, watch } from 'vue';

export interface TextDraft {
  text: string;
  base: string;
}

const drafts = reactive(new Map<string, TextDraft>());

export function draftOf(key: string): TextDraft | undefined {
  return drafts.get(key);
}

export function setDraft(key: string, text: string, base: string): void {
  if (text === base) drafts.delete(key);
  else drafts.set(key, { text, base });
}

export function clearDraft(key: string): void {
  drafts.delete(key);
}

export function clearProjectDrafts(projectId: string): void {
  for (const key of drafts.keys()) if (key.startsWith(`${projectId}:`)) drafts.delete(key);
}

export function useDraftText(options: {
  key: () => string;
  current: () => string;
  refresh: () => Promise<string>;
  save: (text: string) => Promise<unknown>;
}) {
  const saving = ref(false);
  const saved = ref(false);
  const failure = ref<unknown>(null);
  const seen = ref<string>();
  const found = ref<string>();

  const draft = computed(() => draftOf(options.key()));
  const current = computed(() => found.value ?? options.current());
  const text = computed(() => draft.value?.text ?? current.value);
  const dirty = computed(() => draft.value !== undefined && draft.value.text !== current.value);
  const conflict = computed(() => dirty.value && draft.value!.base !== current.value);

  watch(options.current, () => { found.value = undefined; });
  watch(conflict, (now) => { if (now) seen.value = current.value; }, { immediate: true });
  watch(options.key, () => {
    saved.value = false;
    failure.value = null;
    seen.value = undefined;
    found.value = undefined;
  });

  function input(value: string): void {
    setDraft(options.key(), value, draft.value?.base ?? current.value);
    saved.value = false;
    failure.value = null;
  }

  async function save(): Promise<boolean> {
    const pending = draft.value;
    if (pending === undefined || saving.value) return false;
    const key = options.key();
    const known = seen.value;
    saving.value = true;
    failure.value = null;
    try {
      const now = await options.refresh();
      if (now !== pending.base && known !== now) {
        found.value = now;
        seen.value = now;
        return false;
      }
      await options.save(pending.text);
      const after = draftOf(key);
      if (after === undefined || after.text === pending.text) clearDraft(key);
      else setDraft(key, after.text, pending.text);
      if (options.key() === key) {
        found.value = pending.text;
        saved.value = draftOf(key) === undefined;
      }
      return true;
    } catch (error) {
      failure.value = error;
      return false;
    } finally {
      saving.value = false;
    }
  }

  return { text, dirty, conflict, saving, saved, failure, input, save };
}
