// @vitest-environment jsdom
import { ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInputHistory } from '../../src/renderer/client/composables/useInputHistory';
import { createComposerSnapshot, textToDoc, type ComposerDocumentSnapshot } from '../../src/renderer/editor/model';
import { loadComposerTargetForEdit, type EditableComposerTarget } from '../../src/renderer/components/chat/loadComposerForEdit';

const UNSENT_LONG_DRAFT = '未发送的长篇方案草稿：先梳理边界条件，再补齐回归单测与截图对照。';
const PREVIOUS_TURN_TEXT = '帮我排查为什么点击撤销后会丢草稿';

function createEditableComposer(sessionId = 'session-undo-draft') {
  const text = ref('');
  const currentSnapshot = ref<ComposerDocumentSnapshot | undefined>(undefined);
  const loadedAttachments = ref<number>(0);

  const history = useInputHistory({
    text,
    editorRef: ref(null),
    sessionId: () => sessionId,
    getSnapshot: () => currentSnapshot.value,
    onRecall: (recalled, snapshot) => {
      text.value = recalled;
      currentSnapshot.value = snapshot;
    },
  });

  const isEmpty = () => text.value.trim().length === 0;

  const target: EditableComposerTarget = {
    loadForEdit(value: string, snapshot?: ComposerDocumentSnapshot): void {
      text.value = value;
      currentSnapshot.value = snapshot ?? (value ? createComposerSnapshot(textToDoc(value), [], []) : undefined);
    },
    getUnsentDraft() {
      if (isEmpty()) return null;
      return { text: text.value, snapshot: currentSnapshot.value };
    },
    rememberInHistory(entry: string, snapshot?: ComposerDocumentSnapshot): void {
      history.push(entry, snapshot);
    },
    loadAttachmentsForEdit(atts): void {
      loadedAttachments.value = atts.length;
    },
  };

  function clearDraft(): void {
    text.value = '';
    currentSnapshot.value = undefined;
  }

  function pressArrowUp(): void {
    if (history.canRecallOlder()) {
      history.recallOlder();
    }
  }

  return { text, currentSnapshot, history, target, isEmpty, clearDraft, pressArrowUp };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadComposerTargetForEdit unsent draft protection', () => {
  it('does not pollute input history when loading an undone turn into an empty composer', () => {
    const composer = createEditableComposer();
    expect(composer.isEmpty()).toBe(true);

    expect(loadComposerTargetForEdit(composer.target, PREVIOUS_TURN_TEXT)).toBe(true);
    expect(composer.text.value).toBe(PREVIOUS_TURN_TEXT);
    expect(composer.history.hasHistory()).toBe(false);
  });

  it('stashes an unsent long draft and its snapshot into input history before replacing with the undone turn so ArrowUp recalls it', () => {
    const composer = createEditableComposer();
    const draftSnapshot = createComposerSnapshot(textToDoc(UNSENT_LONG_DRAFT), [], []);
    composer.target.loadForEdit(UNSENT_LONG_DRAFT, draftSnapshot);
    expect(composer.text.value).toBe(UNSENT_LONG_DRAFT);

    const undoneSnapshot = createComposerSnapshot(textToDoc(PREVIOUS_TURN_TEXT), [], []);
    expect(loadComposerTargetForEdit(composer.target, PREVIOUS_TURN_TEXT, undefined, undefined, undoneSnapshot)).toBe(
      true,
    );
    expect(composer.text.value).toBe(PREVIOUS_TURN_TEXT);
    expect(composer.history.hasHistory()).toBe(true);

    composer.clearDraft();
    expect(composer.text.value).toBe('');

    composer.pressArrowUp();
    expect(composer.text.value).toBe(UNSENT_LONG_DRAFT);
    expect(composer.currentSnapshot.value?.doc).toEqual(draftSnapshot.doc);
  });
});
