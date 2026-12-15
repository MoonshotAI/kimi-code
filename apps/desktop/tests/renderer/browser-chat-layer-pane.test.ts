import { describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

import type { BrowserChatLayerCommand } from '../../src/shared/browser-chat-layer';
import {
  createRemoteConversationPane,
  decodeBrowserChatLayerArgs,
  encodeBrowserChatLayerArgs,
} from '../../src/renderer/composables/browserChatLayerPane';

describe('browser chat layer pane args', () => {
  it('turns reactive values into plain clones and files into bytes that decode back to files', async () => {
    const payload = reactive({ text: 'hi', nested: { n: 1 } });
    const file = new File(['abc'], 'a.txt', { type: 'text/plain', lastModified: 7 });
    const encoded = await encodeBrowserChatLayerArgs([payload, [file], undefined]);
    expect(encoded[0]).toEqual({ text: 'hi', nested: { n: 1 } });
    expect(structuredClone(encoded)).toEqual(encoded);
    const [, files, missing] = decodeBrowserChatLayerArgs(encoded);
    expect(missing).toBeUndefined();
    const [decoded] = files as File[];
    expect(decoded).toBeInstanceOf(File);
    expect({ name: decoded!.name, type: decoded!.type, lastModified: decoded!.lastModified }).toEqual({ name: 'a.txt', type: 'text/plain', lastModified: 7 });
    expect(await decoded!.text()).toBe('abc');
  });
});

describe('remote conversation pane', () => {
  it('sends composer calls to the layer and answers queries from the mirrored state', async () => {
    const send = vi.fn<(command: BrowserChatLayerCommand) => void>();
    const pane = createRemoteConversationPane(send);
    expect(pane.isComposerEmpty()).toBe(true);
    expect(pane.insertComposerQuote('quote')).toBe(false);
    expect(pane.focusComposer()).toBe(true);

    pane.setState({ composerEmpty: false, insertable: true, popupOpen: true });
    expect(pane.isComposerEmpty()).toBe(false);
    expect(pane.composerPopupOpen()).toBe(true);
    expect(pane.insertComposerPathMention('/a', 'file')).toBe(true);

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls.map(([command]) => command)).toEqual([
      { method: 'insertComposerQuote', args: ['quote'] },
      { method: 'focusComposer', args: [] },
      { method: 'insertComposerPathMention', args: ['/a', 'file'] },
    ]);
  });
});
