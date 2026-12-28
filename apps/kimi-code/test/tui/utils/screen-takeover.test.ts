import { describe, expect, it } from 'vitest';

import type { Component, Terminal } from '@moonshot-ai/pi-tui';
import { Text, TuiAltScreen, TuiDomScreen, TuiMainScreen } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, TextBlock, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';

import {
  beginScreenTakeover,
  endScreenTakeover,
  hasActiveScreenTakeover,
} from '#/tui/utils/screen-takeover';

function stubTerminal(): Terminal {
  return {
    start: () => {},
    stop: () => {},
    drainInput: async () => {},
    write: () => {},
    get columns() {
      return 80;
    },
    get rows() {
      return 24;
    },
    get kittyProtocolActive() {
      return false;
    },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
}

function line(text: string): Component {
  return new Text(text, 0, 0);
}

async function shown(vt: VirtualTerminal): Promise<string[]> {
  await vt.waitForRender();
  return vt.getViewport().map((row) => row.trimEnd());
}

describe('screen-takeover', () => {
  it('swaps and restores root children in regular mode and tracks active state', () => {
    const ui = new TuiMainScreen(stubTerminal());
    const transcript = line('transcript');
    const editor = line('editor');
    ui.addChild(transcript);
    ui.addChild(editor);

    expect(hasActiveScreenTakeover(ui)).toBe(false);

    const viewer = line('viewer');
    const takeover = beginScreenTakeover(ui, viewer);
    expect(hasActiveScreenTakeover(ui)).toBe(true);
    expect(ui.children).toEqual([viewer]);

    endScreenTakeover(ui, takeover);
    expect(hasActiveScreenTakeover(ui)).toBe(false);
    expect(ui.children).toEqual([transcript, editor]);
  });

  it('shows the viewer over the whole screen in fullscreen mode, and the layout root again once it ends', async () => {
    const vt = new VirtualTerminal(20, 3);
    const ui = new TuiAltScreen(vt);
    const mainRoot = line('main-layout');
    ui.setLayoutRoot(mainRoot);
    ui.start();
    try {
      expect(await shown(vt)).toEqual(['main-layout', '', '']);
      expect(hasActiveScreenTakeover(ui)).toBe(false);

      const takeover = beginScreenTakeover(ui, line('viewer'));
      expect(hasActiveScreenTakeover(ui)).toBe(true);
      expect(await shown(vt)).toEqual(['viewer', '', '']);

      endScreenTakeover(ui, takeover);
      expect(hasActiveScreenTakeover(ui)).toBe(false);
      expect(ui.getLayoutRoot()).toBe(mainRoot);
      expect(await shown(vt)).toEqual(['main-layout', '', '']);
    } finally {
      ui.stop();
    }
  });

  it('nests takeovers (viewer opened from a viewer) until all are ended', async () => {
    const vt = new VirtualTerminal(20, 3);
    const ui = new TuiAltScreen(vt);
    const mainRoot = line('main-layout');
    ui.setLayoutRoot(mainRoot);
    ui.start();
    try {
      const first = beginScreenTakeover(ui, line('browser'));
      const second = beginScreenTakeover(ui, line('detail'));
      expect(hasActiveScreenTakeover(ui)).toBe(true);
      expect(await shown(vt)).toEqual(['detail', '', '']);

      endScreenTakeover(ui, second);
      expect(hasActiveScreenTakeover(ui)).toBe(true);
      expect(await shown(vt)).toEqual(['browser', '', '']);
      endScreenTakeover(ui, first);
      expect(hasActiveScreenTakeover(ui)).toBe(false);
      expect(ui.getLayoutRoot()).toBe(mainRoot);
      expect(await shown(vt)).toEqual(['main-layout', '', '']);
    } finally {
      ui.stop();
    }
  });

  it('ignores duplicate or unregistered endScreenTakeover calls idempotently', () => {
    const ui = new TuiMainScreen(stubTerminal());
    const original = line('original');
    ui.addChild(original);

    const viewer = line('viewer');
    const takeover = beginScreenTakeover(ui, viewer);
    endScreenTakeover(ui, takeover);

    const replacement = line('replacement');
    ui.clear();
    ui.addChild(replacement);

    endScreenTakeover(ui, takeover);
    endScreenTakeover(ui, { kind: 'children', children: [original] });
    expect(hasActiveScreenTakeover(ui)).toBe(false);
    expect(ui.children).toEqual([replacement]);
  });

  it('replaces the layout root directly on TuiDomScreen without wrapping the previous root', async () => {
    const vt = new VirtualTerminal(20, 3);
    const ui = new TuiDomScreen(vt);
    const mainBox = new Box();
    mainBox.append(new TextBlock('dom-main'));
    const mainRoot: DomComponent = {
      render: () => ['dom-main'],
      invalidate: () => {},
      [DOM_ELEMENT]: () => mainBox,
    };
    const viewer = line('dom-viewer');
    ui.setLayoutRoot(mainRoot);
    ui.start();
    try {
      expect(await shown(vt)).toEqual(['dom-main', '', '']);
      expect(mainBox.isConnected).toBe(true);

      const takeover = beginScreenTakeover(ui, viewer);
      expect(ui.getLayoutRoot()).toBe(viewer);
      expect(hasActiveScreenTakeover(ui)).toBe(true);
      expect(await shown(vt)).toEqual(['dom-viewer', '', '']);
      expect(mainBox.isConnected).toBe(false);

      endScreenTakeover(ui, takeover);
      expect(ui.getLayoutRoot()).toBe(mainRoot);
      expect(hasActiveScreenTakeover(ui)).toBe(false);
      expect(await shown(vt)).toEqual(['dom-main', '', '']);
      expect(mainBox.isConnected).toBe(true);
    } finally {
      ui.stop();
    }
  });
});
