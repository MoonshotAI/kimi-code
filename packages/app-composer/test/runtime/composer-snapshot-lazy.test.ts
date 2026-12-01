// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComposerEditor } from '../../src/runtime/createEditor';
import type { ComposerEditorApi } from '../../src/runtime/contracts';

const editors: ComposerEditorApi[] = [];

function mountEditor(onSnapshotChange: () => void): ComposerEditorApi {
  const host = document.createElement('div');
  document.body.append(host);
  const editor = createComposerEditor(host, {
    initialText: 'hello',
    onChange: () => {},
    handleKeyDown: () => false,
    onSnapshotChange,
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('composer snapshot laziness', () => {
  it('does not clone the document until a consumer pulls the snapshot', () => {
    const clone = vi.spyOn(globalThis, 'structuredClone');
    let notified = 0;
    const editor = mountEditor(() => {
      notified += 1;
    });
    const baseline = clone.mock.calls.length;

    editor.insertTextAt(0, 'x');

    expect(notified).toBeGreaterThan(0);
    expect(clone.mock.calls.length).toBe(baseline);

    const snapshot = editor.getSnapshot();
    expect(snapshot.version).toBe(1);
    expect(clone.mock.calls.length).toBeGreaterThan(baseline);

    const afterPull = clone.mock.calls.length;
    editor.getSnapshot();
    expect(clone.mock.calls.length).toBe(afterPull);
  });
});
