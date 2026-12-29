import type { BrowserCapture } from '../../../src/renderer/core/browserReference';
import { describe, expect, it, vi } from 'vitest';
import type { ComposerEditorApi } from '../../../src/renderer/editor/runtime';
import { browserMentionReference, removedBrowserCaptureBindings, restoreBrowserCaptureBookmark } from '../../../src/renderer/features/composer/browserReferences';

function editor(restored: boolean, connected = true) {
  const methods = { dom: { isConnected: connected }, restoreSelectionBookmark: vi.fn(() => restored), getText: () => 'Existing text', setSelectionRange: vi.fn() };
  return { methods, api: methods as unknown as ComposerEditorApi };
}

describe('browser capture insertion bookmark', () => {
  it('keeps the mapped insertion point when the bookmark can be restored', () => {
    const { methods, api } = editor(true);
    expect(restoreBrowserCaptureBookmark(api, 'bookmark', new AbortController().signal)).toBe(true);
    expect(methods.restoreSelectionBookmark).toHaveBeenCalledWith('bookmark');
    expect(methods.setSelectionRange).not.toHaveBeenCalled();
  });

  it('appends after existing text when a same-scope bookmark no longer resolves', () => {
    const { methods, api } = editor(false);
    expect(restoreBrowserCaptureBookmark(api, 'missing', new AbortController().signal)).toBe(true);
    expect(methods.setSelectionRange).toHaveBeenCalledWith(13, 13);
  });

  it('does not touch selection after cancellation or editor disposal', () => {
    const { methods, api } = editor(true);
    const cancelled = new AbortController();
    cancelled.abort();
    expect(restoreBrowserCaptureBookmark(api, 'bookmark', cancelled.signal)).toBe(false);
    expect(methods.restoreSelectionBookmark).not.toHaveBeenCalled();
    const gone = editor(false, false);
    expect(restoreBrowserCaptureBookmark(gone.api, 'bookmark', new AbortController().signal)).toBe(false);
    expect(gone.methods.setSelectionRange).not.toHaveBeenCalled();
  });
});

describe('browser mention re-insertion', () => {
  it('carries the latest comment and screenshot preference for the same capture', () => {
    const references = [
      { id: 'ref-1', captureId: 'cap-1', comment: 'First note', includeScreenshot: true },
      { id: 'ref-2', captureId: 'cap-2', comment: 'Other capture', includeScreenshot: true },
      { id: 'ref-3', captureId: 'cap-1', comment: 'Latest note', includeScreenshot: false },
    ];
    expect(browserMentionReference('cap-1', references, 'ref-new')).toEqual({
      id: 'ref-new', captureId: 'cap-1', comment: 'Latest note', includeScreenshot: false,
    });
  });

  it('inserts a blank reference when the capture has no prior reference', () => {
    expect(browserMentionReference('cap-new', [{ id: 'ref-1', captureId: 'cap-1', comment: 'Unrelated' }], 'ref-new')).toEqual({
      id: 'ref-new', captureId: 'cap-new',
    });
  });
});

it('keeps a shared native marker until its final local capture is removed', () => {
  const first = { id: 'first', bindingId: 'native' } as BrowserCapture;
  const second = { id: 'second', bindingId: 'native' } as BrowserCapture;
  expect(removedBrowserCaptureBindings([first, second], [second])).toEqual([]);
  expect(removedBrowserCaptureBindings([first, second], [])).toEqual([second]);
});
