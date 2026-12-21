import {
  resetCapabilitiesCache,
  Text,
  TuiDomScreen,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  ScrollView,
  TextBlock,
  themeColor,
  withAlpha,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { NotifyPanelComponent } from '#/tui/components/chrome/notify-panel';
import { PreviewChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { Markdown } from '#/tui/components/markdown/markdown';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { mountFooter } from '#/tui/tui-state';
import {
  setMarkdownAltScreenActive,
  setMarkdownMermaidMode,
  setMarkdownRenderRequester,
} from '#/tui/utils/markdown-options';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

import { enableOsc22CursorCapture, parityAppState } from '../../../helpers/element-parity';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native' as const),
}));

const WIDE_FLOWCHART =
  'flowchart LR\n  AlphaNode[Alpha Start]-->BetaNode[Beta Middle]-->GammaNode[Gamma Stage]-->DeltaNode[Delta Next]-->EpsilonNode[Epsilon End]\n';

const TITLED_FLOWCHART =
  '---\ntitle: Flow Title\n---\nflowchart LR\n  A[Start]-->|go|B[End]\n';

type Cell = readonly [x: number, y: number];
type State = ReturnType<typeof createTUIState>;

function fence(body: string): string {
  return `\`\`\`mermaid\n${body}\`\`\``;
}

async function mountDom(
  width = 80,
  height = 24,
): Promise<{ state: State; vt: VirtualTerminal; screen: TuiDomScreen }> {
  const state = createTUIState({
    initialAppState: parityAppState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(width, height);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  if (!(state.ui instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');
  return { state, vt, screen: state.ui };
}

async function reportTerminalBg(vt: VirtualTerminal): Promise<void> {
  currentTheme.setTerminalBackground('#1E1E1E');
  vt.sendInput('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
  vt.sendInput('\u001B[?1;2c');
  for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function rowOf(vt: VirtualTerminal, text: string): number {
  return screenRows(vt).findIndex((row) => row.includes(text));
}

function cellOf(vt: VirtualTerminal, text: string): Cell {
  const y = rowOf(vt, text);
  if (y < 0) throw new Error(`missing "${text}" in:\n${screenRows(vt).join('\n')}`);
  return [screenRows(vt)[y]!.indexOf(text), y];
}

function bgKey(vt: VirtualTerminal, [x, y]: Cell): string {
  const cell = vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

function fgKey(vt: VirtualTerminal, [x, y]: Cell): string {
  const cell = vt.getCell(x, y);
  return `${String(cell.fgMode)}:${String(cell.fg)}`;
}

async function emitPointer(
  vt: VirtualTerminal,
  screen: TuiDomScreen,
  code: number,
  final: 'M' | 'm',
  [x, y]: Cell,
): Promise<void> {
  vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
  screen.renderNow();
  await vt.flush();
}

async function dragSelect(vt: VirtualTerminal, from: Cell, to: Cell): Promise<string | undefined> {
  const mocked = vi.mocked(copyTextToClipboard);
  mocked.mockClear();
  vt.sendInput(`\u001B[<0;${String(from[0] + 1)};${String(from[1] + 1)}M`);
  vt.sendInput(`\u001B[<32;${String(to[0] + 1)};${String(to[1] + 1)}M`);
  vt.sendInput(`\u001B[<0;${String(to[0] + 1)};${String(to[1] + 1)}m`);
  await vt.waitForRender();
  return mocked.mock.calls.at(-1)?.[0];
}

function findElements<T extends Element>(root: Element, predicate: (el: Element) => el is T): T[] {
  const found: T[] = [];
  const visit = (el: Element): void => {
    if (predicate(el)) found.push(el);
    for (const child of el.children) visit(child);
  };
  visit(root);
  return found;
}

function findScrollView(root: Element): ScrollView {
  const views = findElements(root, (el): el is ScrollView => el instanceof ScrollView);
  if (views.length !== 1) throw new Error(`expected 1 ScrollView, found ${String(views.length)}`);
  return views[0]!;
}

function findHorizontalScrollView(root: Element): ScrollView {
  const views = findElements(
    root,
    (el): el is ScrollView => el instanceof ScrollView && el.style.overflowX === 'auto',
  );
  if (views.length !== 1) {
    throw new Error(`expected 1 horizontal ScrollView, found ${String(views.length)}`);
  }
  return views[0]!;
}

class Swatch implements DomComponent {
  private readonly box = new Box();

  constructor() {
    for (const [label, alpha] of [
      ['hover swatch', POINTER_TEXT_ALPHA.hovered],
      ['press swatch', POINTER_TEXT_ALPHA.pressed],
    ] as const) {
      const block = new TextBlock(label);
      block.style.backgroundColor = withAlpha(themeColor('text'), alpha);
      this.box.append(block);
    }
    for (const [label, token, bold] of [
      ['role border', 'border', false],
      ['role text', 'text', false],
      ['role accent', 'accent', false],
      ['role muted', 'textMuted', false],
      ['role title', 'accent', true],
      ['role success', 'success', false],
      ['role warning', 'warning', false],
    ] as const) {
      const block = new TextBlock(label);
      block.style.color = themeColor(token);
      if (bold) block.style.bold = true;
      this.box.append(block);
    }
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}
}

let savedChalkLevel = chalk.level;

beforeEach(() => {
  savedChalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  vi.useRealTimers();
  chalk.level = savedChalkLevel;
  resetCapabilitiesCache();
  setMarkdownMermaidMode('final');
  setMarkdownAltScreenActive(false);
  setMarkdownRenderRequester(() => {});
  currentTheme.setPalette(darkColors);
  currentTheme.setTerminalBackground(undefined);
  vi.mocked(copyTextToClipboard).mockReset();
  vi.mocked(copyTextToClipboard).mockResolvedValue('native');
});

describe('MermaidBlock on TuiDomScreen', () => {
  it('renders wide diagrams inside a horizontal ScrollView instead of falling back to source, supports wheel, Shift+wheel, scrollbar drag and clean copy', async () => {
    let now = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { state, vt, screen } = await mountDom(80, 24);
    try {
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(`Overview:\n\n${fence(WIDE_FLOWCHART)}`);
      state.transcriptContainer.addChild(assistant);
      screen.renderNow();
      await vt.flush();

      const rows = screenRows(vt);
      const joined = rows.join('\n');
      expect(joined).not.toContain('mermaid diagram too wide');
      expect(joined).not.toContain('```mermaid');
      expect(joined).toContain('Alpha Start');
      expect(joined).not.toContain('Epsilon End');

      const view = findScrollView(assistant[DOM_ELEMENT]());
      expect(view.style.overflowX).toBe('auto');
      expect(view.style.overflowY).toBe('hidden');
      expect(view.scrollWidth).toBe(90);
      expect(view.clientWidth).toBeLessThan(90);
      expect(view.scrollLeft).toBe(0);

      const artRow = rowOf(vt, 'Alpha Start');
      expect(rows[artRow - 1]).toContain('┌─────────────┐');
      expect(rows[artRow + 1]).toContain('└─────────────┘');
      const barRow = artRow + 2;
      expect(rows[barRow]).toContain('━');
      expect(rows[barRow]).toContain('─');
      expect(rowOf(vt, '[Copy Source]')).toBe(barRow + 1);

      const artCell: Cell = [CHROME_GUTTER + 4, artRow];
      const wheel = async (button: number, count: number): Promise<void> => {
        for (let step = 0; step < count; step++) {
          now += 100;
          await emitPointer(vt, screen, button, 'M', artCell);
        }
      };

      await wheel(67, 3);
      expect(view.scrollLeft).toBeGreaterThan(0);
      const afterSideways = view.scrollLeft;

      await wheel(69, 2);
      expect(view.scrollLeft).toBeGreaterThan(afterSideways);
      const afterShiftDown = view.scrollLeft;

      await wheel(68, 1);
      expect(view.scrollLeft).toBeLessThan(afterShiftDown);
      const afterShiftUp = view.scrollLeft;

      await wheel(66, 1);
      expect(view.scrollLeft).toBeLessThan(afterShiftUp);

      const barRect = view.getBoundingClientRect();
      const thumbX = screenRows(vt)[barRow]!.indexOf('━');
      expect(thumbX).toBeGreaterThanOrEqual(barRect.x);
      await emitPointer(vt, screen, 0, 'M', [thumbX, barRow]);
      expect(screenRows(vt)[barRow]).toContain('█');
      await emitPointer(vt, screen, 32, 'M', [barRect.x + barRect.width - 1, barRow]);
      await emitPointer(vt, screen, 0, 'm', [barRect.x + barRect.width - 1, barRow]);
      expect(view.scrollLeft).toBe(view.scrollWidth - view.clientWidth);
      expect(screenRows(vt)[artRow]).toContain('Epsilon End');

      const epsilonCell = cellOf(vt, 'Epsilon End');
      const copied = await dragSelect(vt, epsilonCell, [epsilonCell[0] + 'Epsilon End'.length - 1, barRow + 1]);
      expect(copied).toContain('Epsilon End');
      expect(copied).not.toContain('[Copy Source]');
    } finally {
      perfSpy.mockRestore();
      screen.stop();
    }
  });

  it('keeps Mermaid scrollLeft at 0 when vertical wheel scrolling passes over a wide diagram with stray horizontal drift events', async () => {
    let now = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { state, vt, screen } = await mountDom(80, 16);
    try {
      const above = new Text(
        Array.from({ length: 12 }, (_, index) => `above line ${String(index)}`).join('\n'),
        0,
        0,
      );
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(fence(WIDE_FLOWCHART));
      const below = new Text(
        Array.from({ length: 24 }, (_, index) => `below line ${String(index)}`).join('\n'),
        0,
        0,
      );
      state.transcriptContainer.addChild(above);
      state.transcriptContainer.addChild(assistant);
      state.transcriptContainer.addChild(below);
      screen.renderNow();
      await vt.flush();

      screen.scrollToTop();
      await vt.waitForRender();

      const view = findScrollView(assistant[DOM_ELEMENT]());
      expect(view.scrollWidth).toBeGreaterThan(view.clientWidth);
      expect(view.scrollLeft).toBe(0);
      const scrolling = screen.document.scrollingElement!;
      expect(scrolling.scrollTop).toBe(0);

      const pointerAt: Cell = [CHROME_GUTTER + 6, 4];
      for (const button of [65, 65, 67, 65, 66, 65, 67, 65, 67, 65, 66, 65, 67, 65]) {
        now += 80;
        await emitPointer(vt, screen, button, 'M', pointerAt);
      }

      expect(scrolling.scrollTop).toBeGreaterThan(0);
      expect(view.scrollLeft).toBe(0);

      const diagramRow = rowOf(vt, 'Alpha Start');
      expect(diagramRow).toBeGreaterThanOrEqual(0);
      now += 250;
      for (const button of [67, 67, 67]) {
        now += 100;
        await emitPointer(vt, screen, button, 'M', [CHROME_GUTTER + 6, diagramRow]);
      }
      expect(view.scrollLeft).toBeGreaterThan(0);
    } finally {
      perfSpy.mockRestore();
      screen.stop();
    }
  });

  it('adds and removes the horizontal scrollbar when resizing across the diagram width threshold', async () => {
    const { state, vt, screen } = await mountDom(80, 24);
    try {
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(fence(WIDE_FLOWCHART));
      state.transcriptContainer.addChild(assistant);
      screen.renderNow();
      await vt.flush();

      const view = findScrollView(assistant[DOM_ELEMENT]());
      view.scrollLeft = 10;
      screen.renderNow();
      await vt.flush();
      expect(view.scrollLeft).toBe(10);
      expect(screenRows(vt).some((row) => row.includes('━'))).toBe(true);

      vt.resize(110, 24);
      await vt.waitForRender();
      expect(view.scrollLeft).toBe(0);
      expect(view.scrollWidth).toBeLessThanOrEqual(view.clientWidth);
      expect(screenRows(vt).some((row) => row.includes('━'))).toBe(false);
      expect(screenRows(vt).join('\n')).toContain('Epsilon End');
      const bottomRow = rowOf(vt, '└─────────────┘');
      expect(rowOf(vt, '[Copy Source]')).toBe(bottomRow + 1);

      vt.resize(70, 24);
      await vt.waitForRender();
      expect(view.scrollWidth).toBeGreaterThan(view.clientWidth);
      expect(screenRows(vt).some((row) => row.includes('━'))).toBe(true);
    } finally {
      screen.stop();
    }
  });

  it('renders normal-width diagrams with native DOM role colors, updates on theme switch, and copies cleanly without Copy Source', async () => {
    const { state, vt, screen } = await mountDom(80, 24);
    try {
      state.transcriptContainer.addChild(new Swatch());
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(`Before.\n\n${fence(TITLED_FLOWCHART)}\n\nAfter.`);
      state.transcriptContainer.addChild(assistant);
      screen.renderNow();
      await vt.flush();

      const view = findScrollView(assistant[DOM_ELEMENT]());
      expect(view.scrollWidth).toBeLessThanOrEqual(view.clientWidth);
      expect(screenRows(vt).some((row) => row.includes('━'))).toBe(false);

      const titleCell = cellOf(vt, 'Flow Title');
      const borderCell = cellOf(vt, '┌───────┐');
      const textCell = cellOf(vt, 'Start');
      const edgeCell = cellOf(vt, '────▶');
      const labelCell = cellOf(vt, 'go');

      expect(fgKey(vt, titleCell)).toBe(fgKey(vt, cellOf(vt, 'role title')));
      expect(vt.getCell(titleCell[0], titleCell[1]).bold).toBe(true);
      expect(fgKey(vt, borderCell)).toBe(fgKey(vt, cellOf(vt, 'role border')));
      expect(fgKey(vt, textCell)).toBe(fgKey(vt, cellOf(vt, 'role text')));
      expect(fgKey(vt, edgeCell)).toBe(fgKey(vt, cellOf(vt, 'role accent')));
      expect(fgKey(vt, labelCell)).toBe(fgKey(vt, cellOf(vt, 'role muted')));

      const copied = await dragSelect(vt, cellOf(vt, 'Before.'), cellOf(vt, 'After.'));
      expect(copied).toContain('Flow Title');
      expect(copied).toContain('Start');
      expect(copied).toContain('End');
      expect(copied).not.toContain('[Copy Source]');

      const darkBorderFg = fgKey(vt, borderCell);
      currentTheme.setPalette(lightColors);
      screen.requestRender();
      await vt.waitForRender();
      expect(fgKey(vt, cellOf(vt, '┌───────┐'))).not.toBe(darkBorderFg);
    } finally {
      screen.stop();
    }
  });

  it('keeps warning and source code fallback on TuiDomScreen for unsupported diagrams', async () => {
    const { state, vt, screen } = await mountDom(80, 24);
    try {
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(fence('gantt\n  title Plan\n  Task :2026-01-01, 3d\n'));
      state.transcriptContainer.addChild(assistant);
      screen.renderNow();
      await vt.flush();

      const text = screenRows(vt).join('\n');
      expect(text).toContain('gantt diagrams are not drawn in the terminal');
      expect(text).toContain('```mermaid');
      expect(text).toContain('[Copy Source]');
      expect(findElements(assistant[DOM_ELEMENT](), (el): el is ScrollView => el instanceof ScrollView)).toHaveLength(0);
    } finally {
      screen.stop();
    }
  });

  it('styles Copy Source with 8%/14% hover and pressed backgrounds, cancels outer clicks, copies and reverts after 1500ms, and handles drag-out/back-in', async () => {
    const { state, vt, screen } = await mountDom(80, 24);
    try {
      await reportTerminalBg(vt);
      state.transcriptContainer.addChild(new Swatch());
      const markdown = new Markdown(
        `Intro line\n\n${fence('flowchart LR\n  A-->B\n')}`,
        2,
        0,
        createMarkdownTheme(),
        undefined,
        { copySource: true },
      );
      const plainMarkdown = new Markdown(fence('flowchart LR\n  X-->Y\n'), 2, 0, createMarkdownTheme());
      state.transcriptContainer.addChild(markdown);
      state.transcriptContainer.addChild(plainMarkdown);
      screen.renderNow();
      await vt.flush();

      const outerClicks: number[] = [];
      state.transcriptContainer[DOM_ELEMENT]().addEventListener('click', () => outerClicks.push(1));

      expect(screenRows(vt).filter((row) => row.includes('[Copy Source]'))).toHaveLength(1);
      const buttonCell = cellOf(vt, '[Copy Source]');
      expect(buttonCell[0]).toBe(CHROME_GUTTER + 2);

      const hoverBg = bgKey(vt, cellOf(vt, 'hover swatch'));
      const pressBg = bgKey(vt, cellOf(vt, 'press swatch'));
      const idleBg = bgKey(vt, buttonCell);
      const accentFg = fgKey(vt, cellOf(vt, 'role accent'));
      const successFg = fgKey(vt, cellOf(vt, 'role success'));
      const warningFg = fgKey(vt, cellOf(vt, 'role warning'));
      expect(new Set([idleBg, hoverBg, pressBg]).size).toBe(3);
      expect(fgKey(vt, buttonCell)).toBe(accentFg);
      expect(vt.getCell(buttonCell[0], buttonCell[1]).bold).toBe(false);

      const introCell = cellOf(vt, 'Intro line');
      expect(await dragSelect(vt, introCell, [introCell[0] + 4, introCell[1]])).toBe('Intro');
      expect(screen.hasActiveSelection()).toBe(true);
      vi.mocked(copyTextToClipboard).mockClear();

      await emitPointer(vt, screen, 35, 'M', buttonCell);
      expect(bgKey(vt, buttonCell)).toBe(hoverBg);
      expect(bgKey(vt, [buttonCell[0] + '[Copy Source]'.length + 1, buttonCell[1]])).toBe(idleBg);
      expect(vt.getCell(buttonCell[0], buttonCell[1]).bold).toBe(false);

      await emitPointer(vt, screen, 0, 'M', buttonCell);
      expect(bgKey(vt, buttonCell)).toBe(pressBg);
      expect(vt.getCell(buttonCell[0], buttonCell[1]).bold).toBe(true);
      expect(screen.hasActiveSelection()).toBe(true);

      const outsideCell: Cell = [buttonCell[0] + 20, buttonCell[1]];
      await emitPointer(vt, screen, 32, 'M', outsideCell);
      expect(bgKey(vt, buttonCell)).toBe(idleBg);
      expect(vt.getCell(buttonCell[0], buttonCell[1]).bold).toBe(false);
      await emitPointer(vt, screen, 0, 'm', outsideCell);
      expect(copyTextToClipboard).not.toHaveBeenCalled();

      await emitPointer(vt, screen, 0, 'M', outsideCell);
      await emitPointer(vt, screen, 32, 'M', buttonCell);
      await emitPointer(vt, screen, 0, 'm', buttonCell);
      expect(copyTextToClipboard).not.toHaveBeenCalled();

      outerClicks.length = 0;
      await emitPointer(vt, screen, 35, 'M', buttonCell);
      await emitPointer(vt, screen, 0, 'M', buttonCell);
      await emitPointer(vt, screen, 32, 'M', outsideCell);
      await emitPointer(vt, screen, 32, 'M', buttonCell);
      expect(bgKey(vt, buttonCell)).toBe(pressBg);
      expect(vt.getCell(buttonCell[0], buttonCell[1]).bold).toBe(true);

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vt.sendInput(`\u001B[<0;${String(buttonCell[0] + 1)};${String(buttonCell[1] + 1)}m`);
      await vi.advanceTimersByTimeAsync(0);
      screen.renderNow();
      await Promise.all([vt.flush(), vi.advanceTimersByTimeAsync(10)]);

      expect(outerClicks).toEqual([]);
      expect(copyTextToClipboard).toHaveBeenCalledWith('flowchart LR\n  A-->B');
      const copiedCell = cellOf(vt, '[Copied]');
      expect(fgKey(vt, copiedCell)).toBe(successFg);
      expect(vt.getCell(copiedCell[0], copiedCell[1]).bold).toBe(false);

      await vi.advanceTimersByTimeAsync(1500);
      vi.useRealTimers();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, '[Copy Source]')).toBe(buttonCell[1]);
      expect(fgKey(vt, buttonCell)).toBe(accentFg);

      vi.mocked(copyTextToClipboard).mockRejectedValueOnce(new Error('clipboard unavailable'));
      await emitPointer(vt, screen, 0, 'M', buttonCell);
      await emitPointer(vt, screen, 0, 'm', buttonCell);
      expect(outerClicks).toEqual([]);
      await vi.waitFor(async () => {
        screen.renderNow();
        await vt.flush();
        expect(rowOf(vt, '[Copy failed]')).toBe(buttonCell[1]);
      });
      expect(fgKey(vt, cellOf(vt, '[Copy failed]'))).toBe(warningFg);
    } finally {
      vi.useRealTimers();
      screen.stop();
    }
  });

  it('preserves intro paragraph selection when streaming ends with a Mermaid block and keeps Mermaid scrollLeft across theme updates', async () => {
    const { state, vt, screen } = await mountDom(80, 24);
    try {
      const reply = `Intro paragraph.\n\n${fence(WIDE_FLOWCHART)}\n\nOutro paragraph.`;
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(reply, { transient: true });
      state.transcriptContainer.addChild(assistant);
      screen.renderNow();
      await vt.flush();

      const introCell = cellOf(vt, 'Intro paragraph.');
      const introBlockBefore = findElements(
        assistant[DOM_ELEMENT](),
        (el): el is TextBlock => el instanceof TextBlock && el.textContent.includes('Intro paragraph.'),
      )[0];
      expect(introBlockBefore).toBeDefined();
      expect(await dragSelect(vt, introCell, [introCell[0] + 4, introCell[1]])).toBe('Intro');
      expect(screen.hasActiveSelection()).toBe(true);

      assistant.updateContent(reply, { transient: false });
      screen.requestRender();
      await vt.waitForRender();

      const introBlockAfter = findElements(
        assistant[DOM_ELEMENT](),
        (el): el is TextBlock => el instanceof TextBlock && el.textContent.includes('Intro paragraph.'),
      )[0];
      expect(introBlockAfter).toBe(introBlockBefore);
      expect(screen.hasActiveSelection()).toBe(true);
      expect(vt.getCell(introCell[0], introCell[1]).inverse).toBe(true);

      const view = findScrollView(assistant[DOM_ELEMENT]());
      view.scrollLeft = 12;
      screen.renderNow();
      await vt.flush();

      const themedMarkdown = new Markdown(
        fence(WIDE_FLOWCHART),
        0,
        0,
        createMarkdownTheme(),
        undefined,
        { copySource: true },
      );
      state.transcriptContainer.addChild(themedMarkdown);
      screen.renderNow();
      await vt.flush();
      const themedView = findScrollView(themedMarkdown[DOM_ELEMENT]());
      themedView.scrollLeft = 12;
      screen.renderNow();
      await vt.flush();

      currentTheme.setPalette(lightColors);
      themedMarkdown.setTheme(createMarkdownTheme());
      screen.requestRender();
      await vt.waitForRender();

      expect(findScrollView(themedMarkdown[DOM_ELEMENT]())).toBe(themedView);
      expect(themedView.scrollLeft).toBe(12);
      expect(view.scrollLeft).toBe(12);
    } finally {
      screen.stop();
    }
  });

  it('scrolls wide Mermaid diagrams horizontally with wheel and Shift+wheel inside DockSection and ChoicePicker markdown notices', async () => {
    let now = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { state, vt, screen } = await mountDom(80, 32);
    try {
      const panel = new NotifyPanelComponent({ maxBodyRows: 8, screenRows: () => vt.rows });
      panel.upsert({
        id: 'tc-1',
        agentId: 'main',
        time: 0,
        text: `${fence(WIDE_FLOWCHART)}\n\n- row 1\n- row 2\n- row 3\n- row 4\n- row 5\n- row 6`,
      });
      state.notifyPanel = panel;
      state.notifyPanelContainer.addChild(panel);
      screen.renderNow();
      await vt.flush();

      const notifyMermaid = findHorizontalScrollView(screen.document.root);
      expect(notifyMermaid.scrollWidth).toBeGreaterThan(notifyMermaid.clientWidth);
      expect(notifyMermaid.scrollLeft).toBe(0);

      const notifyArtRow = rowOf(vt, 'Alpha Start');
      expect(notifyArtRow).toBeGreaterThanOrEqual(0);
      const notifyArtCell: Cell = [CHROME_GUTTER + 4, notifyArtRow];
      for (const button of [67, 67, 67]) {
        now += 100;
        await emitPointer(vt, screen, button, 'M', notifyArtCell);
      }
      expect(notifyMermaid.scrollLeft).toBeGreaterThan(0);
      const afterNotifySideways = notifyMermaid.scrollLeft;

      for (const button of [69, 69]) {
        now += 100;
        await emitPointer(vt, screen, button, 'M', notifyArtCell);
      }
      expect(notifyMermaid.scrollLeft).toBeGreaterThan(afterNotifySideways);

      expect(screenRows(vt).join('\n')).not.toContain('row 6');
      now += 250;
      for (const button of [65, 65, 65]) {
        now += 100;
        await emitPointer(vt, screen, button, 'M', notifyArtCell);
      }
      expect(screenRows(vt).join('\n')).toContain('row 6');

      state.notifyPanelContainer.clear();

      const picker = new PreviewChoicePickerComponent({
        title: 'Mermaid notice',
        notice: { markdown: fence(WIDE_FLOWCHART) },
        options: [
          { value: 'a', label: 'Option A' },
          { value: 'b', label: 'Option B' },
        ],
        layout: { maxBodyRows: 6 },
        preview: {
          render: () => ['  preview line'],
          invalidate: () => {},
          dispose: () => {},
        },
        onSelect: () => {},
        onCancel: () => {},
      });
      state.editorContainer.clear();
      state.editorContainer.addChild(picker);
      screen.setFocus(picker);
      screen.renderNow();
      await vt.flush();

      const pickerMermaid = findHorizontalScrollView(screen.document.root);
      expect(pickerMermaid.scrollWidth).toBeGreaterThan(pickerMermaid.clientWidth);
      expect(pickerMermaid.scrollLeft).toBe(0);

      const pickerArtRow = rowOf(vt, 'Alpha Start');
      expect(pickerArtRow).toBeGreaterThanOrEqual(0);
      const pickerArtCell: Cell = [CHROME_GUTTER + 5, pickerArtRow];
      now += 250;
      for (const button of [67, 67, 67]) {
        now += 100;
        await emitPointer(vt, screen, button, 'M', pickerArtCell);
      }
      expect(pickerMermaid.scrollLeft).toBeGreaterThan(0);
      const afterPickerSideways = pickerMermaid.scrollLeft;

      for (const button of [69, 69]) {
        now += 100;
        await emitPointer(vt, screen, button, 'M', pickerArtCell);
      }
      expect(pickerMermaid.scrollLeft).toBeGreaterThan(afterPickerSideways);
    } finally {
      perfSpy.mockRestore();
      screen.stop();
    }
  });

  it('switches from horizontal trackpad scroll to mixed vertical scroll within 130ms and after hitting the right edge without moving the pointer off Mermaid', async () => {
    let now = 1_000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { state, vt, screen } = await mountDom(80, 20);
    try {
      const ultraWideFlowchart = [
        'flowchart LR',
        '  N1["Stage 01 Ingress Gateway"] --> N2["Stage 02 Auth Validator"] --> N3["Stage 03 Rate Limiter"] --> N4["Stage 04 Shard Router"] --> N5["Stage 05 Queue Broker"] --> N6["Stage 06 Worker Pool"] --> N7["Stage 07 Audit Store"] --> N8["Stage 08 Metric Sink"]',
        '  M1["Replica 01 Ingress"] --> M2["Replica 02 Auth"] --> M3["Replica 03 Limiter"] --> M4["Replica 04 Router"] --> M5["Replica 05 Broker"] --> M6["Replica 06 Worker"] --> M7["Replica 07 Store"] --> M8["Replica 08 Sink"]',
      ].join('\n');

      const above = new Text(
        Array.from({ length: 14 }, (_, index) => `conversation lead ${String(index)}`).join('\n'),
        0,
        0,
      );
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(`${fence(ultraWideFlowchart)}\n`);
      const below = new Text(
        Array.from({ length: 45 }, (_, index) => `conversation follow ${String(index)}`).join('\n'),
        0,
        0,
      );
      state.transcriptContainer.addChild(above);
      state.transcriptContainer.addChild(assistant);
      state.transcriptContainer.addChild(below);
      screen.renderNow();
      await vt.flush();

      const view = findScrollView(assistant[DOM_ELEMENT]());
      const scrolling = screen.document.scrollingElement!;
      const maxScrollLeft = view.scrollWidth - view.clientWidth;
      expect(maxScrollLeft).toBeGreaterThan(120);

      scrolling.scrollTop = 10;
      screen.renderNow();
      await vt.flush();

      const rectA = view.getBoundingClientRect();
      const centerA: Cell = [
        rectA.x + Math.floor(rectA.width / 2),
        rectA.y + Math.floor(rectA.height / 2),
      ];
      expect(centerA[1]).toBeGreaterThanOrEqual(2);
      expect(centerA[1]).toBeLessThan(16);

      for (let i = 0; i < 30; i++) {
        now += 35;
        await emitPointer(vt, screen, 67, 'M', centerA);
      }
      expect(view.scrollLeft).toBeGreaterThan(0);
      expect(view.scrollLeft).toBeLessThan(maxScrollLeft);

      const scrollTopBeforeMidSwitch = scrolling.scrollTop;
      now += 130;
      for (const button of [65, 66, 65, 65, 65, 66, 65, 65, 65, 65]) {
        now += 20;
        await emitPointer(vt, screen, button, 'M', centerA);
      }
      expect(scrolling.scrollTop - scrollTopBeforeMidSwitch).toBeGreaterThanOrEqual(6);

      now += 300;
      scrolling.scrollTop = 10;
      screen.renderNow();
      await vt.flush();

      const rectB = view.getBoundingClientRect();
      const centerB: Cell = [
        rectB.x + Math.floor(rectB.width / 2),
        rectB.y + Math.floor(rectB.height / 2),
      ];

      while (view.scrollLeft < maxScrollLeft) {
        now += 16;
        await emitPointer(vt, screen, 67, 'M', centerB);
      }
      expect(view.scrollLeft).toBe(maxScrollLeft);
      for (let momentum = 0; momentum < 15; momentum++) {
        now += 16;
        await emitPointer(vt, screen, 67, 'M', centerB);
      }

      const scrollTopBeforeEdgeSwitch = scrolling.scrollTop;
      for (const button of [65, 66, 65, 65, 65, 66, 65, 65, 65, 65]) {
        now += 16;
        await emitPointer(vt, screen, button, 'M', centerB);
      }
      expect(scrolling.scrollTop - scrollTopBeforeEdgeSwitch).toBeGreaterThanOrEqual(6);
    } finally {
      perfSpy.mockRestore();
      screen.stop();
    }
  });

  it('emits pointer OSC 22 cursor when hovering Mermaid Copy Source button', async () => {
    const { state, vt, screen } = await mountDom(80, 20);
    const osc22 = enableOsc22CursorCapture(vt);

    try {
      const assistant = new AssistantMessageComponent();
      assistant.updateContent(fence(TITLED_FLOWCHART));
      state.transcriptContainer.addChild(assistant);
      screen.requestRender();
      await vt.waitForRender();

      const copyCell = cellOf(vt, '[Copy Source]');
      await emitPointer(vt, screen, 35, 'M', [copyCell[0] + 2, copyCell[1]]);
      expect(osc22().at(-1)).toBe('pointer');

      const artCell = cellOf(vt, 'Start');
      await emitPointer(vt, screen, 35, 'M', [artCell[0], artCell[1]]);
      expect(osc22().at(-1)).toBe('');
    } finally {
      screen.stop();
    }
  });
});

describe('MermaidBlock legacy hosts regression', () => {
  it('keeps byte-identical wide fallback and alt-screen button behavior when disconnected from TuiDomScreen', () => {
    const doc = fence(WIDE_FLOWCHART);
    const mdRegular = new Markdown(doc, 0, 0, createMarkdownTheme(), undefined, { copySource: true });
    const regularLines = mdRegular.render(60);
    const regularPlain = regularLines.map(stripAnsi).join('\n');
    expect(regularPlain).toContain('mermaid diagram too wide to render (needs 90 columns)');
    expect(regularPlain).toContain('```mermaid');
    expect(regularPlain).not.toContain('[Copy Source]');

    const assistantRegular = new AssistantMessageComponent();
    assistantRegular.updateContent(doc);
    const assistantRegularPlain = assistantRegular.render(62).map(stripAnsi).join('\n');
    expect(assistantRegularPlain).toContain('mermaid diagram too wide to render (needs 90 columns)');
    expect(assistantRegularPlain).toContain('```mermaid');
    expect(assistantRegularPlain).not.toContain('[Copy Source]');

    setMarkdownAltScreenActive(true);
    const mdAlt = new Markdown(doc, 0, 0, createMarkdownTheme(), undefined, { copySource: true });
    const altPlain = mdAlt.render(60).map(stripAnsi).join('\n');
    expect(altPlain).toContain('mermaid diagram too wide to render (needs 90 columns)');
    expect(altPlain).toContain('[Copy Source]');

    const assistantAlt = new AssistantMessageComponent();
    assistantAlt.updateContent(doc);
    const assistantAltPlain = assistantAlt.render(62).map(stripAnsi).join('\n');
    expect(assistantAltPlain).toContain('mermaid diagram too wide to render (needs 90 columns)');
    expect(assistantAltPlain).toContain('[Copy Source]');
  });
});
