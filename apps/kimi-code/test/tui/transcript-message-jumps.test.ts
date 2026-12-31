import {
  getKeybindings,
  Text,
  type Component,
  type Focusable,
  type Terminal,
  type TuiAltScreen,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  DOM_ELEMENT,
  type DomComponent,
  Input,
  renderElementToAnsiLines,
  TextBlock,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { createTUIState } from '#/tui/kimi-tui';
import { mountFooter, setEditorSlot } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';

const WIDTH = 80;
const HEIGHT = 24;
const PREVIOUS = '\u001B[1;5A';
const NEXT = '\u001B[1;5B';
const ALT_UP = '\u001B[1;3A';
const ALT_DOWN = '\u001B[1;3B';
const BOTTOM = 'following the end';

type State = ReturnType<typeof createTUIState>;

function appState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-1',
    permissionMode: 'manual',
    planMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: 'dark',
    version: '0.0.0-test',
    editorCommand: null,
    notifications: { enabled: true, condition: 'unfocused' },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    availableModels: {},
    availableProviders: {},
    sessionTitle: null,
    mcpServersSummary: null,
    tuiMode: 'fullscreen',
  };
}

interface Mounted {
  readonly state: State;
  readonly vt: VirtualTerminal;
  readonly ui: TuiAltScreen | TuiDomScreen;
  readonly editorKeys: string[];
}

const mounted: Mounted[] = [];

afterEach(() => {
  for (const { state } of mounted.splice(0)) state.ui.stop();
  getKeybindings().setUserBindings({});
});

async function mount(tuiDom: boolean, turns: number): Promise<Mounted> {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom,
  });
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  const editorKeys: string[] = [];
  state.editor.onPreInput = (data) => {
    editorKeys.push(data);
    return false;
  };
  for (let turn = 1; turn <= turns; turn++) {
    const question = new UserMessageComponent(`question ${turn}`);
    markTranscriptComponent(question, {
      id: `u${turn}`,
      kind: 'user',
      content: `question ${turn}`,
      renderMode: 'plain',
    });
    state.transcriptContainer.addChild(question);
    state.transcriptContainer.addChild(new AssistantMessageComponent());
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 2 }, (_, line) => `output ${turn}.${line}`).join('\n'), 0, 0),
    );
    state.transcriptContainer.addChild(new ElementBlock(`card ${turn}.0\ncard ${turn}.1`));
    const answer = new AssistantMessageComponent();
    answer.updateContent(`answer ${turn}\n\nmore of answer ${turn}\n\nend of answer ${turn}`);
    state.transcriptContainer.addChild(answer);
  }
  state.ui.start();
  await vt.waitForRender();
  const ui = state.ui as TuiAltScreen | TuiDomScreen;
  const result = { state, vt, ui, editorKeys };
  mounted.push(result);
  return result;
}

async function press(vt: VirtualTerminal, key: string): Promise<void> {
  vt.sendInput(key);
  await vt.waitForRender();
}

interface Seen {
  readonly top: number;
  readonly rows: string;
  readonly following: boolean;
}

async function pressAll({ vt, ui }: Mounted, keys: readonly string[]): Promise<Seen[]> {
  const seen: Seen[] = [];
  for (const key of keys) {
    await press(vt, key);
    const rows = vt
      .getViewport()
      .slice(1, 3)
      .map((row) => row.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '').trimEnd())
      .join('\n');
    seen.push({ top: ui.viewportTop, rows, following: ui.isFollowingOutput });
  }
  return seen;
}

function messagesAtTop(seen: readonly Seen[]): string[] {
  return seen.map(({ rows, following }) =>
    following ? BOTTOM : (/(?:question|answer) \d/.exec(rows)?.[0] ?? rows),
  );
}

class ElementBlock implements DomComponent {
  private readonly box = new Box();

  constructor(text: string) {
    this.box.append(new TextBlock(text));
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(width: number): string[] {
    return renderElementToAnsiLines(this.box, width);
  }

  invalidate(): void {}
}

class RecordingPanel implements Component, Focusable {
  focused = false;
  readonly keys: string[] = [];

  constructor(readonly capturesViewportInput: boolean) {}

  render(): string[] {
    return ['panel'];
  }

  handleInput(data: string): void {
    this.keys.push(data);
  }

  invalidate(): void {}
}

describe('jumping between messages on TuiDomScreen', () => {
  it('stops at the questions and answers where TuiAltScreen stops, and stays put at either end', async () => {
    const keys = [...Array.from({ length: 6 }, () => PREVIOUS), ...Array.from({ length: 6 }, () => NEXT)];
    const dom = await mount(true, 3);
    const alt = await mount(false, 3);
    expect(dom.ui.isFollowingOutput).toBe(true);

    const seen = await pressAll(dom, keys);
    expect(messagesAtTop(seen)).toEqual([
      'question 2',
      'question 2',
      'answer 1',
      'question 1',
      'question 1',
      'question 1',
      'question 1',
      'answer 1',
      'question 2',
      BOTTOM,
      BOTTOM,
      BOTTOM,
    ]);
    expect(seen.slice(3, 6).map(({ top }) => top)).toEqual([0, 0, 0]);
    expect(await pressAll(alt, keys)).toEqual(seen);
    expect(dom.editorKeys).toEqual([]);
  });

  it('keeps the keys from the input box, which keeps its text and caret', async () => {
    const dom = await mount(true, 3);
    for (const key of ['draft', '\u001B[D', '\u001B[D']) await press(dom.vt, key);
    const caret = dom.state.editor.getCursor();
    dom.editorKeys.length = 0;
    const start = dom.ui.viewportTop;

    const [up, down] = await pressAll(dom, [PREVIOUS, NEXT]);
    expect(up!.top).toBeLessThan(start);
    expect(down!.top).toBeGreaterThan(up!.top);
    expect(dom.state.editor.getText()).toBe('draft');
    expect(dom.state.editor.getCursor()).toEqual(caret);
    expect(dom.editorKeys).toEqual([]);
  });

  it('follows the keys that the user binds the jumps to', async () => {
    const dom = await mount(true, 3);
    const alt = await mount(false, 3);
    getKeybindings().setUserBindings({
      'tui.altScreen.previousPrompt': 'alt+up',
      'tui.altScreen.nextPrompt': 'alt+down',
    });
    const start = dom.ui.viewportTop;
    const keys = [PREVIOUS, ALT_UP, ALT_UP, ALT_UP, ALT_DOWN];

    const seen = await pressAll(dom, keys);
    expect(seen[0]!.top).toBe(start);
    expect(messagesAtTop(seen.slice(1))).toEqual(['question 2', 'question 2', 'answer 1', 'question 2']);
    expect(dom.editorKeys).toEqual([PREVIOUS]);
    expect(await pressAll(alt, keys)).toEqual(seen);
    expect(alt.editorKeys).toEqual([PREVIOUS]);
  });

  it('jumps from a component that is not an element, and from the search box as TuiAltScreen does', async () => {
    const dom = await mount(true, 3);
    const start = dom.ui.viewportTop;
    const panel = new RecordingPanel(false);
    setEditorSlot(dom.state, panel);
    dom.state.ui.setFocus(panel);
    await dom.vt.waitForRender();
    await press(dom.vt, PREVIOUS);
    expect(dom.ui.viewportTop).toBeLessThan(start);
    expect(panel.keys).toEqual([]);

    const fromSearch: string[][] = [];
    for (const tuiDom of [false, true]) {
      const search = await mount(tuiDom, 3);
      search.ui.openSearch();
      await search.vt.waitForRender();
      fromSearch.push(messagesAtTop(await pressAll(search, [PREVIOUS, PREVIOUS, PREVIOUS, NEXT])));
    }
    expect(fromSearch).toEqual([
      ['question 2', 'question 2', 'answer 1', 'question 2'],
      ['question 2', 'question 2', 'answer 1', 'question 2'],
    ]);
  });

  it('leaves the keys to a focused component that takes the viewport keys, and to a modal dialog', async () => {
    const dom = await mount(true, 3);
    const start = dom.ui.viewportTop;
    const panel = new RecordingPanel(true);
    setEditorSlot(dom.state, panel);
    dom.state.ui.setFocus(panel);
    await dom.vt.waitForRender();
    await press(dom.vt, PREVIOUS);
    expect(dom.ui.viewportTop).toBe(start);
    expect(panel.keys).toEqual([PREVIOUS]);

    const modal = await mount(true, 3);
    const dialog = new Dialog();
    const field = new Input();
    const fieldKeys: string[] = [];
    field.addEventListener('keydown', (event) => fieldKeys.push(event.sequence));
    dialog.append(field);
    (modal.ui as TuiDomScreen).document.root.append(dialog);
    dialog.showModal();
    await modal.vt.waitForRender();
    const modalStart = modal.ui.viewportTop;
    await press(modal.vt, PREVIOUS);
    expect(modal.ui.viewportTop).toBe(modalStart);
    expect(fieldKeys).toEqual([PREVIOUS]);
    expect(modal.editorKeys).toEqual([]);
  });

  it('leaves the keys to the input box while the transcript has nothing to scroll', async () => {
    const dom = await mount(true, 1);
    expect(dom.ui.viewportTop).toBe(0);
    await pressAll(dom, [PREVIOUS, NEXT]);
    expect(dom.ui.viewportTop).toBe(0);
    expect(dom.editorKeys).toEqual([PREVIOUS, NEXT]);
  });
});
