/**
 * Fullscreen mouse contract for the docked dialogs and the takeover viewer.
 *
 * These cases drive real SGR input through the alternate-screen renderer so the
 * layout's pointer index, the dialog's part dispatch and the body ScrollView
 * are all exercised together — the unit tests call `handleMouse` directly and
 * cannot see which layout box the renderer would have hit.
 */
import { describe, expect, it, mock } from 'bun:test';

import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';
import {
  type Component,
  type Focusable,
  type Terminal,
  type TuiAltScreen,
  Text,
} from '@moonshot-ai/pi-tui';

import { ApprovalPreviewViewer } from '#/tui/components/dialogs/approval-preview';
import { ModelSelectorComponent } from '#/tui/components/dialogs/model-selector';
import { QuestionDialogComponent } from '#/tui/components/dialogs/question-dialog';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { UndoSelectorComponent } from '#/tui/components/dialogs/undo-selector';
import { DialogHostController, type DialogHost } from '#/tui/controllers/dialog-host';
import { createTUIState, type KimiTUIOptions } from '#/tui/kimi-tui';
import type { ApprovalController } from '#/tui/reverse-rpc/approval/controller';
import type { QuestionController } from '#/tui/reverse-rpc/question/controller';
import type { AppState } from '#/tui/types';
import { beginScreenTakeover } from '#/tui/utils/screen-takeover';
import { createEmptySessionStats } from '#/tui/utils/session-stats';

import { VirtualTerminal } from '../../../../packages/pi-tui/test/virtual-terminal';

const WIDTH = 120;
const HEIGHT = 30;

const ANSI = /\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g;
const strip = (text: string): string => text.replaceAll(ANSI, '');

function fakeInitialAppState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-1',
    permissionMode: 'manual',
    planMode: false,
    specMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    helloWorldMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    isCompacting: false,
    isReplaying: false,
    cacheReadTokens: 0,
    cacheMissTokens: 0,
    cacheOtherTokens: 0,
    tokenSpeed: 0,
    tokenSpeedAverage: 0,
    sessionStats: createEmptySessionStats(),
    outputTokens: 0,
    locale: 'en',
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
  };
}

async function mountFullscreen(): Promise<{
  state: ReturnType<typeof createTUIState>;
  vt: VirtualTerminal;
}> {
  const opts: KimiTUIOptions = {
    initialAppState: { ...fakeInitialAppState(), tuiMode: 'fullscreen' },
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
  };
  const state = createTUIState(opts);
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function stubDialogHost(state: ReturnType<typeof createTUIState>): DialogHost {
  return { state } as unknown as DialogHost;
}

function mountPanel(
  state: ReturnType<typeof createTUIState>,
  panel: Component & Focusable,
): void {
  const controller = new DialogHostController(
    stubDialogHost(state),
    {} as unknown as ApprovalController,
    {} as unknown as QuestionController,
  );
  controller.mountEditorReplacement(panel);
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => strip(row).trimEnd());
}

function clickAt(vt: VirtualTerminal, x: number, y: number): void {
  vt.sendInput(`\u001B[<0;${String(x)};${String(y)}M`);
  vt.sendInput(`\u001B[<0;${String(x)};${String(y)}m`);
}

/** The column of `text` in a screen row; 0 when the row is missing. */
function columnOf(row: string | undefined, text: string): number {
  return row === undefined ? 0 : row.indexOf(text);
}

/** The last screen row that is only a horizontal rule, or -1. */
function lastRuleRow(screen: readonly string[]): number {
  let row = -1;
  screen.forEach((line, index) => {
    if (/^─+$/.test(line.trim())) row = index;
  });
  return row;
}

function wheelDownAt(vt: VirtualTerminal, x: number, y: number, notches = 1): void {
  for (let i = 0; i < notches; i++) vt.sendInput(`\u001B[<65;${String(x)};${String(y)}M`);
}

function model(alias: string, displayName: string): ModelAlias {
  return {
    provider: 'managed:kimi-code',
    model: alias,
    maxContextSize: 200_000,
    displayName,
    capabilities: ['thinking'],
  } as unknown as ModelAlias;
}

function manyModels(count: number): Record<string, ModelAlias> {
  const out: Record<string, ModelAlias> = {};
  for (let i = 0; i < count; i++) out[`m${String(i)}`] = model(`m${String(i)}`, `Model ${String(i)}`);
  return out;
}

describe('fullscreen mouse — docked dialogs', () => {
  it('scrolls the dialog body instead of the transcript when the wheel is over it', async () => {
    const { state, vt } = await mountFullscreen();
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 200 }, (_, i) => `transcript ${String(i)}`).join('\n'), 0, 0),
    );
    const picker = new ModelSelectorComponent({
      models: manyModels(30),
      currentValue: 'm0',
      currentThinkingEffort: 'off',
      layout: { maxBodyRows: 8 },
      onSelect: mock(),
      onCancel: mock(),
    });
    mountPanel(state, picker);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();
    const alt = state.ui as TuiAltScreen;
    alt.scrollToTop();
    await vt.waitForRender();
    const transcriptTop = alt.viewportTop;

    const before = rows(vt);
    expect(before.some((row) => row.includes('Model 0'))).toBe(true);
    const bodyRow = before.findIndex((row) => row.includes('Model 2'));
    expect(bodyRow).toBeGreaterThan(0);

    wheelDownAt(vt, 10, bodyRow + 1, 3);
    await vt.waitForRender();

    const after = rows(vt);
    expect(alt.viewportTop).toBe(transcriptTop);
    expect(after.some((row) => row.includes('Model 0'))).toBe(false);
    expect(after.some((row) => row.includes('Model 3'))).toBe(true);
  });

  it('contains the wheel over the head: it scrolls the body, not the transcript', async () => {
    const { state, vt } = await mountFullscreen();
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 200 }, (_, i) => `transcript ${String(i)}`).join('\n'), 0, 0),
    );
    const picker = new ModelSelectorComponent({
      models: manyModels(30),
      currentValue: 'm0',
      currentThinkingEffort: 'off',
      layout: { maxBodyRows: 8 },
      onSelect: mock(),
      onCancel: mock(),
    });
    mountPanel(state, picker);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();
    const alt = state.ui as TuiAltScreen;
    alt.scrollToTop();
    await vt.waitForRender();
    const transcriptTop = alt.viewportTop;

    const before = rows(vt);
    const headRow = before.findIndex((row) => row.includes('Select a model'));
    expect(headRow).toBeGreaterThanOrEqual(0);

    wheelDownAt(vt, 10, headRow + 1, 3);
    await vt.waitForRender();

    const after = rows(vt);
    expect(alt.viewportTop).toBe(transcriptTop);
    expect(after.some((row) => row.includes('Model 0'))).toBe(false);
    expect(after.some((row) => row.includes('Model 3'))).toBe(true);
  });

  it('commits the model whose row is clicked', async () => {
    const { state, vt } = await mountFullscreen();
    const onSelect = mock();
    const picker = new ModelSelectorComponent({
      models: manyModels(10),
      currentValue: 'm0',
      currentThinkingEffort: 'off',
      layout: { maxBodyRows: 8 },
      onSelect,
      onCancel: mock(),
    });
    mountPanel(state, picker);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();
    await new Promise<void>((resolve) => setTimeout(resolve, 400));

    const screen = rows(vt);
    const row = screen.findIndex((line) => line.includes('Model 4'));
    const column = columnOf(screen[row], 'Model 4');
    expect(row).toBeGreaterThan(0);
    clickAt(vt, column + 1, row + 1);
    await vt.waitForRender();

    expect(onSelect).toHaveBeenCalledWith({ alias: 'm4', thinking: 'on' });
  });

  it('does not commit a hidden model when the footer rule or a hint row is clicked', async () => {
    const { state, vt } = await mountFullscreen();
    const onSelect = mock();
    const picker = new ModelSelectorComponent({
      models: manyModels(30),
      currentValue: 'm0',
      currentThinkingEffort: 'off',
      layout: { maxBodyRows: 8 },
      onSelect,
      onCancel: mock(),
    });
    mountPanel(state, picker);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();
    await new Promise<void>((resolve) => setTimeout(resolve, 400));

    const screen = rows(vt);
    const bottomRule = lastRuleRow(screen);
    expect(bottomRule).toBeGreaterThan(0);
    clickAt(vt, 10, bottomRule + 1);
    await vt.waitForRender();
    expect(onSelect).not.toHaveBeenCalled();

    // The thinking header is foot text with no hit region: the click must not
    // fall through to the (mostly off-screen) model list underneath it.
    const thinkingRow = screen.findIndex((line) => line.includes('Thinking'));
    expect(thinkingRow).toBeGreaterThan(0);
    clickAt(vt, 6, thinkingRow + 1);
    await vt.waitForRender();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not undo hidden messages when a docked undo selector footer is clicked', async () => {
    const { state, vt } = await mountFullscreen();
    const onSelect = mock();
    const choices = Array.from({ length: 12 }, (_, index) => ({
      id: `c${String(index)}`,
      count: index + 1,
      input: `message ${String(index + 1)}`,
      label: `Undo ${String(index + 1)}`,
    }));
    const selector = new UndoSelectorComponent({
      choices,
      layout: { maxBodyRows: 5, follow: 'end' },
      onSelect,
      onCancel: mock(),
    });
    mountPanel(state, selector);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();
    await new Promise<void>((resolve) => setTimeout(resolve, 400));

    const screen = rows(vt);
    const bottomRule = lastRuleRow(screen);
    expect(bottomRule).toBeGreaterThan(0);
    clickAt(vt, 10, bottomRule + 1);
    await vt.waitForRender();
    expect(onSelect).not.toHaveBeenCalled();

    // A visible row in the docked body still commits, so the foot gating did
    // not disable body clicks.
    const row = screen.findIndex((line) => line.includes('Undo 12'));
    const column = columnOf(screen[row], 'Undo 12');
    expect(row).toBeGreaterThan(0);
    clickAt(vt, column + 1, row + 1);
    await vt.waitForRender();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'c11' }));
  });

  it('switches provider tabs by clicking the strip in a docked tabbed selector', async () => {
    const models: Record<string, ModelAlias> = {
      a: { ...model('a', 'Alpha'), provider: 'provider-a' },
      b: { ...model('b', 'Beta'), provider: 'provider-b' },
    };
    const { state, vt } = await mountFullscreen();
    const picker = new TabbedModelSelectorComponent({
      models,
      currentValue: 'a',
      currentThinkingEffort: 'off',
      layout: { maxBodyRows: 6 },
      onSelect: mock(),
      onCancel: mock(),
    });
    mountPanel(state, picker);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();

    const screen = rows(vt);
    const row = screen.findIndex((line) => line.includes('provider-b'));
    const column = columnOf(screen[row], 'provider-b');
    expect(row).toBeGreaterThan(0);
    clickAt(vt, column + 1, row + 1);
    await vt.waitForRender();

    const after = rows(vt);
    expect(after.some((line) => line.includes('Beta'))).toBe(true);
    expect(after.some((line) => line.includes('Alpha'))).toBe(false);
  });

  it('scrolls a docked question body and answers the clicked option', async () => {
    const { state, vt } = await mountFullscreen();
    const questions = Array.from({ length: 12 }, (_, i) => ({ label: `Choice ${String(i)}` }));
    const answers: string[][] = [];
    const dialog = new QuestionDialogComponent(
      {
        data: {
          id: 'q1',
          tool_call_id: 'tc1',
          questions: [{ question: 'Pick one', multi_select: false, options: questions }],
        },
      },
      (response) => {
        answers.push(response.answers);
      },
      6,
      undefined,
      { layout: { maxBodyRows: 8 } },
    );
    mountPanel(state, dialog);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();
    await new Promise<void>((resolve) => setTimeout(resolve, 400));

    const before = rows(vt);
    const firstOption = before.findIndex((line) => line.includes('Choice 0'));
    expect(firstOption).toBeGreaterThan(0);
    wheelDownAt(vt, 10, firstOption + 1, 3);
    await vt.waitForRender();
    const scrolled = rows(vt);
    expect(scrolled.some((line) => line.includes('Choice 0'))).toBe(false);

    const target = scrolled.findIndex((line) => line.includes('Choice 4'));
    expect(target).toBeGreaterThan(0);
    clickAt(vt, 8, target + 1);
    await vt.waitForRender();

    // A single-select answer advances to the review tab.
    expect(rows(vt).some((line) => line.includes('Review your answer before submit'))).toBe(true);
    expect(answers).toEqual([]);
  });

  it('scrolls and closes a takeover viewer with the wheel and the footer hint', async () => {
    const { state, vt } = await mountFullscreen();
    const content = Array.from({ length: 200 }, (_, i) => `body ${String(i)}`).join('\n');
    let closed = 0;
    const viewer = new ApprovalPreviewViewer(
      {
        block: { type: 'file_content', path: 'src/big.ts', content },
        onClose: () => {
          closed += 1;
        },
      },
      state.terminal,
    );
    beginScreenTakeover(state.ui, viewer);
    (state.ui as TuiAltScreen).setFocus(viewer);
    (state.ui as TuiAltScreen).renderNow();
    await vt.waitForRender();

    expect(rows(vt).some((line) => line.includes('body 0'))).toBe(true);
    wheelDownAt(vt, 10, 5, 5);
    await vt.waitForRender();
    const scrolled = rows(vt);
    expect(scrolled.some((line) => line.includes('body 0'))).toBe(false);
    expect(scrolled.some((line) => line.includes('body 5'))).toBe(true);

    const footerRow = scrolled.findIndex((line) => line.includes('cancel'));
    const cancelColumn = columnOf(scrolled[footerRow], 'cancel');
    expect(footerRow).toBeGreaterThan(0);
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    clickAt(vt, cancelColumn + 1, footerRow + 1);
    await vt.waitForRender();
    expect(closed).toBe(1);
  });
});
