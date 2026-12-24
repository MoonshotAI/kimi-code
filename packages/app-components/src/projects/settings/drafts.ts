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
  target: () => string;
  key: (target: string) => string;
  current: () => string;
  refresh: (target: string) => Promise<string>;
  save: (target: string, text: string) => Promise<unknown>;
}) {
  const savingTargets = reactive(new Set<string>());
  const saved = ref(false);
  const failure = ref<unknown>(null);
  const seen = ref<string>();
  const found = ref<string>();

  const draft = computed(() => draftOf(options.key(options.target())));
  const saving = computed(() => savingTargets.has(options.target()));
  const current = computed(() => found.value ?? options.current());
  const text = computed(() => draft.value?.text ?? current.value);
  const dirty = computed(() => draft.value !== undefined && draft.value.text !== current.value);
  const conflict = computed(() => dirty.value && draft.value!.base !== current.value);

  watch(options.target, () => {
    saved.value = false;
    failure.value = null;
    seen.value = undefined;
    found.value = undefined;
  }, { flush: 'sync' });
  watch(options.current, () => { found.value = undefined; });
  watch(conflict, (now) => { if (now) seen.value = current.value; }, { immediate: true });

  function input(value: string): void {
    setDraft(options.key(options.target()), value, draft.value?.base ?? current.value);
    saved.value = false;
    failure.value = null;
  }

  async function save(): Promise<boolean> {
    const target = options.target();
    const key = options.key(target);
    const pending = draftOf(key);
    if (pending === undefined || savingTargets.has(target)) return false;
    const known = seen.value;
    const isOpen = (): boolean => options.target() === target;
    savingTargets.add(target);
    failure.value = null;
    try {
      const now = await options.refresh(target);
      if (now !== pending.base && known !== now) {
        if (isOpen()) {
          found.value = now;
          seen.value = now;
        }
        return false;
      }
      await options.save(target, pending.text);
      const after = draftOf(key);
      if (after === undefined || after.text === pending.text) clearDraft(key);
      else setDraft(key, after.text, pending.text);
      if (isOpen()) {
        found.value = pending.text;
        saved.value = draftOf(key) === undefined;
      }
      return true;
    } catch (error) {
      if (isOpen()) failure.value = error;
      return false;
    } finally {
      savingTargets.delete(target);
    }
  }

  return { text, dirty, conflict, saving, saved, failure, input, save };
}
