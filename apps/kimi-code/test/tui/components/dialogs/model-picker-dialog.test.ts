import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';
import { Text, TuiAltScreen, TuiDomScreen, TuiMainScreen, visibleWidth, type Terminal } from '@moonshot-ai/pi-tui';
import { Input } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { handleSecondaryModelCommand, showModelPicker } from '#/tui/commands/config';
import { runModelSelector } from '#/tui/commands/prompts';
import {
  ModelPickerDialog,
  openModelPickerDialog,
  type ModelSelectDetail,
} from '#/tui/components/dialogs/model-picker-dialog';
import { ModelSelectorComponent } from '#/tui/components/dialogs/model-selector';
import { ModelSwitchConfirmDialogComponent } from '#/tui/components/dialogs/model-switch-confirm-dialog';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { setLocale } from '#/tui/i18n';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { contrastRatio, parseHexColor } from '#/tui/theme/color-mix';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { documentTheme } from '#/tui/theme/dom-color';
import { editorSlotComponent, mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { MODEL_SWITCH_CACHE_WARNING } from '#/tui/utils/model-switch';

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async () => 'native' as const,
}));

vi.mock('#/utils/model-switch-confirm-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/model-switch-confirm-config')>()),
  needsModelSwitchConfirmConfigRefresh: () => false,
}));

vi.mock('#/utils/effort-switch-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/effort-switch-config')>()),
  needsEffortSwitchConfigRefresh: () => false,
}));

const ESC = '\u001B';
const DOWN = `${ESC}[B`;
const RIGHT = `${ESC}[C`;
const LEFT = `${ESC}[D`;
const SHIFT_TAB = `${ESC}[Z`;
const BACKSPACE = '\u007F';

function makeModel(
  displayName: string,
  provider = 'managed:kimi-code',
  extra: Partial<Omit<ModelAlias, 'provider' | 'model' | 'maxContextSize'>> = {},
): ModelAlias {
  return {
    provider,
    model: displayName.toLowerCase().replaceAll(/[^a-z0-9.-]+/g, '-'),
    maxContextSize: 200_000,
    displayName,
    capabilities: ['thinking'],
    ...extra,
  };
}

function makeEffortModel(
  displayName: string,
  provider: string,
  supportEfforts: readonly string[],
  defaultEffort?: string,
  capabilities: readonly string[] = ['thinking'],
): ModelAlias {
  return makeModel(displayName, provider, {
    capabilities: [...capabilities] as ModelAlias['capabilities'],
    supportEfforts: [...supportEfforts] as ModelAlias['supportEfforts'],
    ...(defaultEffort === undefined ? {} : { defaultEffort: defaultEffort as ModelAlias['defaultEffort'] }),
  });
}

function buildTenProviderCatalog(): {
  readonly models: Record<string, ModelAlias>;
  readonly providers: Readonly<Record<string, { readonly displayName: string }>>;
} {
  const specs = [
    ['managed:kimi-code', 'Kimi Code', 'kimi-k2.5', ['low', 'medium', 'high', 'max'], 'high'],
    ['moonshot', 'Moonshot AI', 'moonshot-k2-instruct', ['low', 'high'], 'high'],
    ['openai', 'OpenAI', 'gpt-5.2-codex', ['low', 'medium', 'high'], 'high'],
    ['xai', 'xAI Grok', 'grok-4.7', ['low', 'high', 'max'], 'high'],
    ['anthropic', 'Anthropic', 'claude-opus-4-6', ['low', 'medium', 'high', 'max'], 'high'],
    ['deepseek', 'DeepSeek', 'deepseek-v3.2', ['low', 'high'], 'low'],
    ['google', 'Google Gemini', 'gemini-2.5-pro', ['low', 'medium', 'high'], 'high'],
    ['zhipu', 'Zhipu GLM', 'glm-5.4', ['low', 'high', 'max'], 'high'],
    ['minimax', 'MiniMax', 'minimax-m2.5', ['low', 'medium', 'high'], 'medium'],
    ['openrouter', 'OpenRouter', 'qwen3-coder-480b', ['low', 'high'], 'high'],
    ['siliconflow', 'SiliconFlow', 'Qwen3-235B-Thinking', ['low', 'medium', 'high'], 'high'],
  ] as const;

  const models: Record<string, ModelAlias> = {};
  const providers: Record<string, { readonly displayName: string }> = {};
  for (const [providerId, providerLabel, modelName, efforts, defEffort] of specs) {
    providers[providerId] = { displayName: providerLabel };
    models[`${providerId}/${modelName}`] = makeEffortModel(
      modelName,
      providerId,
      efforts,
      defEffort,
    );
  }
  models['managed:kimi-code/kimi-plain'] = makeModel('kimi-plain', 'managed:kimi-code', {
    capabilities: [],
  });
  models['deepseek/deepseek-r1'] = makeModel('deepseek-r1', 'deepseek', {
    capabilities: ['always_thinking'],
  });
  return { models, providers };
}

function createInitialAppState(fullscreen = true): AppState {
  return {
    model: 'managed:kimi-code/kimi-k2.5',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-model-dialog',
    permissionMode: 'manual',
    planMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'high',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 200_000,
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
    tuiMode: fullscreen ? 'fullscreen' : 'regular',
    copyOnSelect: false,
  };
}

function applySurfaceColors(screen: TuiDomScreen, light: boolean): void {
  const palette = light ? lightColors : darkColors;
  currentTheme.setPalette(palette);
  screen.document.theme = documentTheme(palette);
}

const activeHosts: TuiDomScreen[] = [];

async function startDomHost({ width = 120, height = 36, light = false } = {}) {
  const state = createTUIState({
    initialAppState: createInitialAppState(true),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(width, height);
  (state.ui as { terminal: Terminal }).terminal = vt;
  const dom = state.ui as TuiDomScreen;
  activeHosts.push(dom);
  applySurfaceColors(dom, light);
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  for (let i = 0; i < 28; i++) {
    state.transcriptContainer.addChild(
      new Text(`  ● transcript background line ${String(i)} with details`, 0, 0),
    );
  }
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, dom, vt };
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(
  vt: VirtualTerminal,
  predicate: (screen: string[]) => boolean,
): Promise<string[]> {
  await vt.flush();
  const current = rows(vt);
  if (predicate(current)) return current;
  for (let attempt = 0; attempt < 50; attempt++) {
    await vt.waitForRender();
    const next = rows(vt);
    if (predicate(next)) return next;
  }
  throw new Error(`Screen did not settle:\n${rows(vt).join('\n')}`);
}

function pointer(vt: VirtualTerminal, code: number, x: number, y: number, final: 'M' | 'm'): void {
  vt.sendInput(`${ESC}[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
}

function clickAt(vt: VirtualTerminal, x: number, y: number, modifiers = 0): void {
  pointer(vt, modifiers, x, y, 'M');
  pointer(vt, modifiers, x, y, 'm');
}

function findOnScreen(screen: readonly string[], text: string): { readonly x: number; readonly y: number } {
  const y = screen.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`Could not find "${text}" on screen:\n${screen.join('\n')}`);
  return { x: screen[y]!.indexOf(text), y };
}

function locateDialogBox(screen: readonly string[]): {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
} {
  for (let y = 0; y < screen.length; y++) {
    const match = /╭─+╮/.exec(screen[y]!);
    if (match === null) continue;
    const left = visibleWidth(screen[y]!.slice(0, match.index));
    const width = match[0].length;
    const right = left + width - 1;
    for (let b = y + 5; b < screen.length; b++) {
      const slice = screen[b]!.slice(left, left + width);
      if (/^╰─+╯$/.test(slice)) {
        const hasTitle = screen.slice(y + 1, b).some((r) => r.includes(' esc'));
        if (hasTitle) {
          return { left, right, top: y, bottom: b, width, height: b - y + 1 };
        }
      }
    }
  }
  throw new Error(`Modal dialog box not found:\n${screen.join('\n')}`);
}

async function openGatewayPicker(gatewayName: string, models: Record<string, ModelAlias>) {
  const { state, dom, vt } = await startDomHost({ width: 60, height: 30 });
  openModelPickerDialog(dom, state, {
    models,
    providers: { gateway: { displayName: gatewayName } },
    currentValue: 'current',
    currentThinkingEffort: 'high',
  });
  await settle(vt, (s) => s.some((r) => r.includes(' esc')));
  const modelRows = (): string[] =>
    rows(vt)
      .filter((row) => /GPT-5\.5|Met/.test(row))
      .map((row) => row.split('│')[1]!.replace('▪', '').trim());
  return { state, vt, modelRows };
}

async function openEffortPicker(size: { width: number; height: number }, warning?: string) {
  const { state, dom, vt } = await startDomHost(size);
  const five = ['low', 'medium', 'high', 'xhigh', 'max'];
  const models: Record<string, ModelAlias> = {
    current: makeEffortModel('GPT-5.5', 'openai', five, 'high'),
    small: makeEffortModel('GPT-5.5 Mini', 'openai', ['low', 'high'], 'high'),
  };
  for (let index = 1; index <= 9; index++) {
    models[`more-${String(index)}`] = makeEffortModel(`Model ${String(index)}`, 'anthropic', index % 2 === 0 ? five : ['low', 'high'], 'high');
  }
  const dialog = openModelPickerDialog(dom, state, {
    models,
    providers: { openai: { displayName: 'OpenAI' }, anthropic: { displayName: 'Anthropic' } },
    currentValue: 'current',
    currentThinkingEffort: 'high',
    warning,
    allowSessionOnly: true,
  });
  const selected = selectionsOf(dialog);
  await settle(vt, (s) => s.some((r) => r.includes('Apply ↵')));
  const dialogRows = (): string[] => {
    const screen = rows(vt);
    const box = locateDialogBox(screen);
    return screen.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
  };
  const activeEffort = (): string | undefined => {
    const screen = rows(vt);
    const thinking = screen.findIndex((r) => /│ {3}Thinking {2}/.test(r));
    return ['Off', 'Low', 'Med', 'High', 'Xhigh', 'Max'].find((label) => {
      const at = findOnScreen(screen.slice(thinking), ` ${label} `);
      return vt.getCell(at.x + 1, at.y + thinking).bold;
    });
  };
  return { state, vt, selected, dialogRows, activeEffort };
}

function selectionsOf(dialog: ModelPickerDialog): ReturnType<typeof vi.fn<(selection: ModelSelectDetail) => void>> {
  const selected = vi.fn<(selection: ModelSelectDetail) => void>();
  dialog.addEventListener('modelselect', ({ detail }) => {
    selected(detail);
  });
  return selected;
}

function closesOf(dialog: ModelPickerDialog): ReturnType<typeof vi.fn<() => void>> {
  const closed = vi.fn<() => void>();
  dialog.addEventListener('close', () => {
    closed();
  });
  return closed;
}

let savedChalkLevel = chalk.level;

beforeEach(() => {
  savedChalkLevel = chalk.level;
  chalk.level = 3;
  currentTheme.setPalette(darkColors);
});

afterEach(() => {
  while (activeHosts.length > 0) {
    activeHosts.pop()?.stop();
  }
  vi.restoreAllMocks();
  chalk.level = savedChalkLevel;
  currentTheme.setPalette(darkColors);
  setLocale('en');
});

describe('ModelPickerDialog on TuiDomScreen', () => {
  it('aligns every header, tab, row, thinking, and footer element to LEFT_RAIL=4 and RIGHT_RAIL=W-5 with zero star column', async () => {
    const { state, dom, vt } = await startDomHost({ width: 120, height: 36 });
    const { models, providers } = buildTenProviderCatalog();
    state.editor.setText('keep editor draft');

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
      warning: 'Short cache warning',
      allowSessionOnly: true,
    });

    const screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('Select a model')) && s.some((r) => r.includes('Apply ↵')),
    );
    expect(state.activeDialog).toBe('model');
    expect(editorSlotComponent(state)).toBe(state.editor);

    const box = locateDialogBox(screen);
    expect(box.width).toBe(84);
    expect(box.height).toBe(27);
    const leftRail = 4;
    const rightRail = box.width - 5;

    const dialogRows = screen.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
    expect(dialogRows.join('\n')).not.toContain('✦');

    const titleRow = dialogRows.find((r) => r.includes('Select a model'))!;
    expect(titleRow.indexOf('Select a model')).toBe(leftRail);
    expect(titleRow.indexOf('esc') + 'esc'.length - 1).toBe(rightRail);

    const warningRow = dialogRows.find((r) => r.includes('Short cache warning'))!;
    expect(warningRow.indexOf('Short cache warning')).toBe(leftRail);

    const searchRowOffset = dialogRows.findIndex((r) => r.includes('Search models'));
    const searchRowY = box.top + searchRowOffset;
    const searchRow = dialogRows[searchRowOffset]!;
    expect(searchRow.indexOf('Search models')).toBe(leftRail);
    const countMatch = /\d+ models/.exec(searchRow)!;
    expect(countMatch.index + countMatch[0].length - 1).toBe(rightRail);
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail, y: searchRowY });

    const tabRow = dialogRows.find((r) => r.includes(' All ') && r.includes('Kimi Code'))!;
    expect(tabRow.indexOf(' All ')).toBe(leftRail);

    const selectedModelRow = dialogRows.find((r) => r.includes('▪ kimi-k2.5'))!;
    expect(selectedModelRow.indexOf(' ▪ ')).toBe(1);
    expect(selectedModelRow.indexOf('kimi-k2.5')).toBe(leftRail);
    expect(selectedModelRow).toContain('  ● current ');
    expect(selectedModelRow.indexOf('Kimi Code') + 'Kimi Code'.length - 1).toBe(rightRail);

    const thinkingRow = dialogRows.find((r) => r.includes('Thinking   Off'))!;
    expect(thinkingRow.indexOf('Thinking  ')).toBe(leftRail);
    const desc = 'Deep reasoning for complex tasks';
    expect(thinkingRow.indexOf(desc) + desc.length - 1).toBe(rightRail);

    const footerRow = dialogRows.find((r) => r.includes('Apply ↵'))!;
    expect(footerRow.indexOf('↑↓ select')).toBe(leftRail);
    const applyEnd = footerRow.indexOf(' Apply ↵ ') + visibleWidth(' Apply ↵ ') - 1;
    expect(applyEnd).toBe(rightRail);

    vt.sendInput('gpt');
    const searched = await settle(vt, (s) =>
      s
        .slice(box.top, box.bottom + 1)
        .some((r) => {
          const slice = r.slice(box.left, box.left + box.width);
          return slice.includes('gpt') && slice.includes(' clear ');
        }),
    );
    const searchedRows = searched.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
    const activeSearchRow = searchedRows.find((r) => r.includes(' clear '))!;
    expect(activeSearchRow.indexOf('gpt')).toBe(leftRail);
    expect(activeSearchRow.indexOf('clear') + 'clear'.length - 1).toBe(rightRail);
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail + 3, y: searchRowY });

    vt.sendInput(ESC);
    const cleared = await settle(vt, (s) => s.some((r) => r.includes('Search models')));
    expect(cleared.some((r) => r.includes('Select a model'))).toBe(true);
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail, y: searchRowY });

    vt.sendInput('你好模型');
    await settle(vt, (s) => s.some((r) => r.includes('你好模型')));
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail + 8, y: searchRowY });

    vt.sendInput(BACKSPACE);
    await settle(vt, (s) => s.some((r) => r.includes('你好模') && !r.includes('你好模型')));
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail + 6, y: searchRowY });

    vt.sendInput('x'.repeat(80));
    const longSearched = await settle(vt, (s) => s.some((r) => r.includes('xxxxx')));
    const longRow = longSearched[searchRowY]!.slice(box.left, box.left + box.width);
    const countIdx = longRow.indexOf('0 / ');
    const overflowCursor = vt.getCursorPosition();
    expect(overflowCursor.y).toBe(searchRowY);
    expect(overflowCursor.x).toBeGreaterThan(box.left + leftRail);
    expect(overflowCursor.x).toBeLessThan(box.left + countIdx);

    vt.sendInput(ESC);
    await settle(vt, (s) => s.some((r) => r.includes('Search models')));
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail, y: searchRowY });

    vt.sendInput('\t');
    const singleTab = await settle(vt, (s) => {
      const slice = s.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
      return slice.some((r) => r.includes('kimi-k2.5')) && !slice.some((r) => r.includes('gpt-5.2-codex'));
    });
    const singleTabRows = singleTab.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
    const singleTabModelRow = singleTabRows.find((r) => r.includes('kimi-k2.5'))!;
    expect(singleTabModelRow).not.toContain('Kimi Code');

    dialog.close();
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    expect(vt.getCursorPosition().y).toBeGreaterThan(box.bottom);
    expect(state.editor.getText()).toBe('keep editor draft');
    expect(state.activeDialog).toBeNull();
    state.ui.stop();
  });

  it('scrolls 10+ provider tabs via initialTabId, ‹/› buttons, horizontal wheel, Shift+wheel, and Tab/Shift+Tab', async () => {
    const { state, dom, vt } = await startDomHost({ width: 100, height: 32 });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      selectedValue: 'siliconflow/Qwen3-235B-Thinking',
      initialTabId: 'siliconflow',
      currentThinkingEffort: 'high',
    });

    let screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('SiliconFlow')) && s.some((r) => r.includes('Qwen3-235B-Thinking')),
    );
    const box = locateDialogBox(screen);
    const getTabLine = (s: readonly string[]): string =>
      s
        .slice(box.top, box.bottom + 1)
        .map((r) => r.slice(box.left, box.left + box.width))
        .find((r) => r.includes('‹') || r.includes('›') || r.includes(' All '))!;

    expect(getTabLine(screen)).toContain(' ‹ ');
    expect(getTabLine(screen)).toContain(' SiliconFlow ');

    const leftArrowPos = findOnScreen(screen, ' ‹ ');
    clickAt(vt, leftArrowPos.x + 1, leftArrowPos.y);
    clickAt(vt, leftArrowPos.x + 1, leftArrowPos.y);
    clickAt(vt, leftArrowPos.x + 1, leftArrowPos.y);
    screen = await settle(vt, (s) => getTabLine(s).includes(' All '));
    expect(getTabLine(screen)).toContain(' › ');

    const tabCenterX = box.left + 20;
    const tabRowY = screen.findIndex((r) => r.slice(box.left, box.left + box.width).includes(' All '));
    pointer(vt, 67, tabCenterX, tabRowY, 'M');
    pointer(vt, 67, tabCenterX, tabRowY, 'M');
    screen = await settle(vt, (s) => getTabLine(s).includes(' ‹ '));

    pointer(vt, 66, tabCenterX, tabRowY, 'M');
    pointer(vt, 66, tabCenterX, tabRowY, 'M');
    screen = await settle(vt, (s) => getTabLine(s).includes(' All '));

    pointer(vt, 69, tabCenterX, tabRowY, 'M');
    pointer(vt, 69, tabCenterX, tabRowY, 'M');
    screen = await settle(vt, (s) => getTabLine(s).includes(' ‹ '));

    vt.sendInput('\t');
    screen = await settle(vt, (s) => getTabLine(s).includes(' All ') && !getTabLine(s).includes(' ‹ '));
    expect(screen.join('\n')).toContain('kimi-k2.5');

    vt.sendInput(SHIFT_TAB);
    screen = await settle(vt, (s) => getTabLine(s).includes(' SiliconFlow ') && getTabLine(s).includes(' ‹ '));
    expect(screen.join('\n')).toContain('Qwen3-235B-Thinking');

    state.ui.stop();
  });

  it('remembers selected model independently per provider tab across Tab cycling and manual row navigation', async () => {
    const { state, dom, vt } = await startDomHost({ width: 100, height: 28 });
    const dialog = openModelPickerDialog(dom, state, {
      models: {
        'alpha/a-1': makeModel('Alpha One', 'alpha'),
        'alpha/a-2': makeModel('Alpha Two', 'alpha'),
        'beta/b-1': makeModel('Beta One', 'beta'),
        'beta/b-2': makeModel('Beta Two', 'beta'),
      },
      providers: {
        alpha: { displayName: 'Provider A' },
        beta: { displayName: 'Provider B' },
      },
      currentValue: 'beta/b-2',
      currentThinkingEffort: 'on',
    });
    const selected = selectionsOf(dialog);

    await settle(vt, (s) => s.some((r) => r.includes('▪ Beta Two')));

    vt.sendInput('\t');
    await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Alpha One')) && !s.some((r) => r.includes('Beta Two')),
    );

    vt.sendInput('\t');
    let screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Beta Two')) && !s.some((r) => r.includes('Alpha One')),
    );
    expect(screen.some((r) => r.includes('▪ Beta One'))).toBe(false);

    vt.sendInput('\t');
    screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Beta Two')) && s.some((r) => r.includes('Alpha One')),
    );
    expect(screen.some((r) => r.includes('▪ Alpha One'))).toBe(false);

    vt.sendInput('\t');
    await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Alpha One')) && !s.some((r) => r.includes('Beta Two')),
    );
    vt.sendInput(SHIFT_TAB);
    await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Beta Two')) && s.some((r) => r.includes('Alpha One')),
    );

    vt.sendInput('\t');
    await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Alpha One')) && !s.some((r) => r.includes('Beta Two')),
    );
    vt.sendInput(DOWN);
    await settle(vt, (s) => s.some((r) => r.includes('▪ Alpha Two')));

    vt.sendInput('\t');
    await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Beta Two')) && !s.some((r) => r.includes('Alpha Two')),
    );

    vt.sendInput('\t');
    screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Beta Two')) && s.some((r) => r.includes('Alpha Two')),
    );

    const providerATab = findOnScreen(screen, ' Provider A ');
    clickAt(vt, providerATab.x + 2, providerATab.y);
    screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('▪ Alpha Two')) && !s.some((r) => r.includes('Beta Two')),
    );
    expect(screen.some((r) => r.includes('▪ Alpha One'))).toBe(false);

    vt.sendInput('\r');
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(selected).toHaveBeenCalledExactlyOnceWith({
      alias: 'alpha/a-2',
      thinking: 'on',
      scope: 'model',
    });

    state.ui.stop();
  });

  it('keeps selection locked across hover, supports click-to-lock + effort pill + Session only / Apply, and double-click commit', async () => {
    const { state, dom, vt } = await startDomHost({ width: 120, height: 36 });
    const { models, providers } = buildTenProviderCatalog();

    const openPicker = (): ReturnType<typeof selectionsOf> =>
      selectionsOf(
        openModelPickerDialog(dom, state, {
          models,
          providers,
          currentValue: 'managed:kimi-code/kimi-k2.5',
          currentThinkingEffort: 'high',
          allowSessionOnly: true,
        }),
      );

    let selected = openPicker();
    let screen = await settle(vt, (s) => s.some((r) => r.includes('▪ kimi-k2.5')));

    const grokPos = findOnScreen(screen, 'grok-4.7');
    pointer(vt, 35, grokPos.x + 2, grokPos.y, 'M');
    await vt.waitForRender();
    screen = rows(vt);
    expect(screen.some((r) => r.includes('▪ kimi-k2.5'))).toBe(true);
    expect(screen.some((r) => r.includes('▪ grok-4.7'))).toBe(false);

    clickAt(vt, grokPos.x + 2, grokPos.y);
    screen = await settle(vt, (s) => s.some((r) => r.includes('▪ grok-4.7')));
    expect(selected).not.toHaveBeenCalled();

    const opusPos = findOnScreen(screen, 'claude-opus-4-6');
    const deepseekPos = findOnScreen(screen, 'deepseek-v3.2');
    pointer(vt, 35, opusPos.x + 2, opusPos.y, 'M');
    pointer(vt, 35, deepseekPos.x + 2, deepseekPos.y, 'M');
    await vt.waitForRender();
    screen = rows(vt);
    expect(screen.some((r) => r.includes('▪ grok-4.7'))).toBe(true);

    const lowPillPos = findOnScreen(screen, ' Low ');
    clickAt(vt, lowPillPos.x + 2, lowPillPos.y);
    screen = await settle(vt, (s) => s.some((r) => r.includes('Fast responses for simple tasks')));

    const sessionBtnPos = findOnScreen(screen, ' Session only ');
    clickAt(vt, sessionBtnPos.x + 3, sessionBtnPos.y);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(selected).toHaveBeenCalledExactlyOnceWith({
      alias: 'xai/grok-4.7',
      thinking: 'low',
      scope: 'session',
    });

    selected = openPicker();
    screen = await settle(vt, (s) => s.some((r) => r.includes('▪ kimi-k2.5')));
    const gptPos = findOnScreen(screen, 'gpt-5.2-codex');
    clickAt(vt, gptPos.x + 2, gptPos.y);
    clickAt(vt, gptPos.x + 2, gptPos.y);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(selected).toHaveBeenCalledExactlyOnceWith({
      alias: 'openai/gpt-5.2-codex',
      thinking: 'high',
      scope: 'model',
    });

    selected = openPicker();
    screen = await settle(vt, (s) => s.some((r) => r.includes('▪ kimi-k2.5')));
    const opus2 = findOnScreen(screen, 'claude-opus-4-6');
    clickAt(vt, opus2.x + 2, opus2.y, 8);
    clickAt(vt, opus2.x + 2, opus2.y, 8);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(selected).toHaveBeenCalledExactlyOnceWith({
      alias: 'anthropic/claude-opus-4-6',
      thinking: 'high',
      scope: 'session',
    });

    state.ui.stop();
  });

  it('preserves selection while wheel-scrolling in view and clamps selection to first/last visible row when scrolled out', async () => {
    const { state, dom, vt } = await startDomHost({ width: 100, height: 26 });
    const models: Record<string, ModelAlias> = {};
    for (let i = 0; i < 24; i++) {
      const id = `m-${String(i).padStart(2, '0')}`;
      models[id] = makeModel(`Model-${String(i).padStart(2, '0')}`, 'managed:kimi-code');
    }

    const dialog = openModelPickerDialog(dom, state, {
      models,
      currentValue: 'm-04',
      selectedValue: 'm-04',
      currentThinkingEffort: 'on',
    });

    let screen = await settle(vt, (s) => s.some((r) => r.includes('▪ Model-04')));
    const listPos = findOnScreen(screen, 'Model-04');

    pointer(vt, 65, listPos.x + 4, listPos.y, 'M');
    await vt.waitForRender();
    screen = rows(vt);
    expect(screen.some((r) => r.includes('▪ Model-04'))).toBe(true);

    for (let i = 0; i < 16; i++) {
      pointer(vt, 65, listPos.x + 4, listPos.y, 'M');
    }
    screen = await settle(vt, (s) => s.some((r) => r.includes('Model-23')));
    const clampedTop = screen.find((r) => r.includes('▪ Model-'));
    expect(clampedTop).toBeDefined();
    const clampedTopName = /▪ (Model-\d+)/.exec(clampedTop!)![1]!;
    const firstShownIdx = screen.findIndex((r) => r.includes('Model-'));
    expect(screen[firstShownIdx]).toContain(`▪ ${clampedTopName}`);

    for (let i = 0; i < 20; i++) {
      pointer(vt, 64, listPos.x + 4, listPos.y, 'M');
    }
    screen = await settle(vt, (s) => s.some((r) => r.includes('Model-00')));
    const modelRows = screen.filter((r) => /Model-\d+/.test(r));
    expect(modelRows.at(-1)).toContain('▪ Model-');

    state.ui.stop();
  });

  it('supports search filtering, clear button, Esc two-step clear/close, backdrop close, and synchronous focus handoff', async () => {
    const { state, dom, vt } = await startDomHost({ width: 110, height: 32 });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
    });
    const selected = selectionsOf(dialog);
    const closed = closesOf(dialog);
    let screen = await settle(vt, (s) => s.some((r) => r.includes('Search models')));

    vt.sendInput('codex');
    screen = await settle(vt, (s) => s.some((r) => r.includes('1 / 13 ') && r.includes(' clear ')));
    expect(screen.some((r) => r.includes('▪ gpt-5.2-codex'))).toBe(true);

    vt.sendInput(`${ BACKSPACE }${ BACKSPACE }xyz`);
    screen = await settle(vt, (s) => s.some((r) => r.includes('No matching models')));

    const clearPos = findOnScreen(screen, ' clear ');
    clickAt(vt, clearPos.x + 2, clearPos.y);
    screen = await settle(vt, (s) => s.some((r) => r.includes('Search models')));

    vt.sendInput('glm 5');
    await settle(vt, (s) => s.some((r) => r.includes(' clear ')));
    vt.sendInput('\u0017');
    await vt.waitForRender();
    vt.sendInput('\u0015');
    screen = await settle(vt, (s) => s.some((r) => r.includes('Search models')));

    vt.sendInput('opus');
    await settle(vt, (s) => s.some((r) => r.includes('▪ claude-opus-4-6')));
    vt.sendInput(ESC);
    screen = await settle(vt, (s) => s.some((r) => r.includes('Search models')));
    expect(closed).not.toHaveBeenCalled();

    const insidePos = findOnScreen(screen, 'Select a model');
    pointer(vt, 0, insidePos.x + 2, insidePos.y, 'M');
    pointer(vt, 32, 0, 0, 'M');
    pointer(vt, 0, 0, 0, 'm');
    await vt.waitForRender();
    expect(closed).not.toHaveBeenCalled();

    clickAt(vt, 0, 0);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(closed).toHaveBeenCalledOnce();
    expect(selected).not.toHaveBeenCalled();
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    expect(state.activeDialog).toBeNull();

    const confirmDialog = new ModelSwitchConfirmDialogComponent({
      fromModel: 'kimi-k2.5',
      toModel: 'grok-4.7',
      sessionType: 'old',
      kind: 'model',
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const handoffPicker = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      selectedValue: 'xai/grok-4.7',
      currentThinkingEffort: 'high',
    });
    const steps: string[] = [];
    handoffPicker.addEventListener('close', () => {
      steps.push('close');
    });
    handoffPicker.addEventListener('modelselect', () => {
      steps.push('modelselect');
      expect(state.activeDialog).toBeNull();
      expect(state.ui.getFocusedComponent()).toBe(state.editor);
      state.activeDialog = 'model-switch-confirm';
      state.ui.setFocus(confirmDialog);
    });
    await settle(vt, (s) => s.some((r) => r.includes('▪ grok-4.7')));
    vt.sendInput('\r');
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(steps).toEqual(['close', 'modelselect']);
    expect(state.activeDialog).toBe('model-switch-confirm');
    expect(state.ui.getFocusedComponent()).toBe(confirmDialog);

    state.ui.stop();
  });

  it('switches to a 2-line Thinking layout on narrow 80x24 terminals without clipping pills or descriptions', async () => {
    const { state, dom, vt } = await startDomHost({ width: 80, height: 24 });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
      warning: MODEL_SWITCH_CACHE_WARNING.en,
      allowSessionOnly: true,
    });

    const screen = await settle(vt, (s) => s.some((r) => r.includes('Thinking  ') && r.includes(' Max ')));
    const box = locateDialogBox(screen);
    expect(box.width).toBe(76);
    expect(box.height).toBe(22);

    const dialogRows = screen.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
    const pillsRowIdx = dialogRows.findIndex((r) => r.includes('Thinking  '));
    expect(pillsRowIdx).toBeGreaterThan(0);
    expect(dialogRows[pillsRowIdx]).toContain(' Off ');
    expect(dialogRows[pillsRowIdx]).toContain(' Max ');
    expect(dialogRows[pillsRowIdx]).not.toContain('Deep reasoning');
    expect(dialogRows[pillsRowIdx + 1]).toContain('Deep reasoning for complex tasks');
    expect(dialogRows[pillsRowIdx + 1]!.indexOf('Deep reasoning for complex tasks')).toBe(4);

    vt.sendInput(LEFT);
    const updated = await settle(vt, (s) => s.some((r) => r.includes('Balanced depth for everyday code')));
    expect(updated.join('\n')).toContain('Balanced depth for everyday code');

    state.ui.stop();
  });

  it('uses a native DOM Input for search with paste normalization, undo/redo, and 3-step selection/query/dialog Escape', async () => {
    const { state, dom, vt } = await startDomHost({ width: 110, height: 32 });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
    });
    const selected = selectionsOf(dialog);
    const closed = closesOf(dialog);
    await settle(vt, (s) => s.some((r) => r.includes('Search models')));

    vt.sendInput(' ');
    await vt.waitForRender();
    expect(rows(vt).some((r) => r.includes('Search models'))).toBe(true);

    vt.sendInput(`${ESC}[200~  claude\n${ESC}[201~`);
    await settle(vt, (s) => s.some((r) => r.includes('▪ claude-opus-4-6')));

    vt.sendInput(`${ESC}z`);
    await settle(vt, (s) => s.some((r) => r.includes('Search models')));

    vt.sendInput(`${ESC}Z`);
    await settle(vt, (s) => s.some((r) => r.includes('▪ claude-opus-4-6')));

    vt.sendInput(`${ESC}[97;9u`);
    await vt.waitForRender();

    vt.sendInput(ESC);
    await vt.waitForRender();
    expect(rows(vt).some((r) => r.includes('▪ claude-opus-4-6'))).toBe(true);
    expect(closed).not.toHaveBeenCalled();

    vt.sendInput(ESC);
    await settle(vt, (s) => s.some((r) => r.includes('Search models')));
    expect(closed).not.toHaveBeenCalled();

    vt.sendInput(ESC);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(closed).toHaveBeenCalledOnce();
    expect(selected).not.toHaveBeenCalled();
    expect(state.ui.getFocusedComponent()).toBe(state.editor);

    state.ui.stop();
  });

  it('keeps search Input focus and advances hardware IME cursor by 4 columns after clicking title or blank description rows', async () => {
    const { state, dom, vt } = await startDomHost({ width: 110, height: 32 });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
      warning: 'Short cache warning',
    });
    const initial = await settle(vt, (s) => s.some((r) => r.includes('Search models')));
    const box = locateDialogBox(initial);
    const leftRail = 4;
    const dialogRows = initial.slice(box.top, box.bottom + 1).map((r) => r.slice(box.left, box.left + box.width));
    const searchRowY = box.top + dialogRows.findIndex((r) => r.includes('Search models'));
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail, y: searchRowY });

    const titlePos = findOnScreen(initial, 'Select a model');
    const warningPos = findOnScreen(initial, 'Short cache warning');
    clickAt(vt, titlePos.x + 2, titlePos.y);
    clickAt(vt, warningPos.x + 4, warningPos.y);
    clickAt(vt, warningPos.x + 4, warningPos.y + 1);
    vt.sendInput('你好');
    await settle(vt, (s) => s.some((r) => r.includes('你好')));
    expect(dom.document.activeElement).toBeInstanceOf(Input);
    expect((dom.document.activeElement as Input).value).toBe('你好');
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail + 4, y: searchRowY });

    vt.sendInput(ESC);
    await settle(vt, (s) => s.some((r) => r.includes('Search models')));
    dom.document.activeElement?.blur();
    expect(dom.document.activeElement).toBeNull();

    clickAt(vt, titlePos.x + 2, titlePos.y);
    vt.sendInput('你好');
    await settle(vt, (s) => s.some((r) => r.includes('你好')));
    expect(dom.document.activeElement).toBeInstanceOf(Input);
    expect((dom.document.activeElement as Input).value).toBe('你好');
    expect(vt.getCursorPosition()).toEqual({ x: box.left + leftRail + 4, y: searchRowY });

    state.ui.stop();
  });

  it('moves the efforts and the buttons that do not fit to further rows', async () => {
    const { state, vt, dialogRows } = await openEffortPicker({ width: 50, height: 24 });
    const footer = (): string[] => {
      const shown = dialogRows();
      return shown.slice(shown.findIndex((r) => /^│ {3}Thinking {2}/.test(r)), -2);
    };
    expect(footer()).toEqual([
      '│   Thinking   Off   Low   Med   High        │',
      '│              Xhigh   Max                   │',
      '│   Deep reasoning for complex tasks         │',
      '│                                            │',
      '│   ↑↓ select · ←→ effort · tab provider     │',
      '│                  Session only   Apply ↵    │',
    ]);

    vt.resize(36, 24);
    await vt.waitForRender();
    expect(footer()).toEqual([
      '│   Thinking   Off   Low       │',
      '│              Med   High      │',
      '│              Xhigh   Max     │',
      '│   Deep reasoning for comp…   │',
      '│                              │',
      '│   ↑↓ select · ←→ effort ·    │',
      '│   tab provider               │',
      '│    Session only   Apply ↵    │',
    ]);

    vt.resize(80, 24);
    await vt.waitForRender();
    const wide = (text: string): string => `│   ${text}`.padEnd(75) + '│';
    expect(footer()).toEqual([
      wide('Thinking   Off   Low   Med   High   Xhigh   Max'),
      wide('Deep reasoning for complex tasks'),
      wide(''),
      wide('↑↓ select · ←→ effort · tab provider         Session only   Apply ↵'),
    ]);

    state.ui.stop();
  });

  it('picks an effort on a further row with the pointer, and passes from row to row with ←/→', async () => {
    const { state, vt, selected, activeEffort } = await openEffortPicker({ width: 44, height: 24 });
    vt.sendInput(`${ESC}]11;rgb:1e1e/1e1e/1e1e\u0007`);
    vt.sendInput(`${ESC}[?1;2c`);
    for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
    const efforts = ['Off', 'Low', 'Med', 'High', 'Xhigh', 'Max'];
    for (const label of efforts) {
      const at = findOnScreen(rows(vt), ` ${label} `);
      const idle = vt.getCell(at.x + 1, at.y).bg;
      pointer(vt, 35, at.x + 1, at.y, 'M');
      await vt.waitForRender();
      expect(vt.getCell(at.x + 1, at.y).bg).not.toBe(idle);
      clickAt(vt, at.x + 1, at.y);
      await vt.waitForRender();
      expect(activeEffort()).toBe(label);
    }
    for (const label of efforts.toReversed().slice(1)) {
      vt.sendInput(LEFT);
      await vt.waitForRender();
      expect(activeEffort()).toBe(label);
    }
    for (const label of efforts.slice(1)) {
      vt.sendInput(RIGHT);
      await vt.waitForRender();
      expect(activeEffort()).toBe(label);
    }
    vt.sendInput('\r');
    expect(selected).toHaveBeenCalledExactlyOnceWith({ alias: 'current', thinking: 'max', scope: 'model' });

    state.ui.stop();
  });

  it.each([undefined, MODEL_SWITCH_CACHE_WARNING.en])('fits narrow and short terminals with the selected model in view, with the warning %s', async (warning) => {
    const { state, vt, dialogRows } = await openEffortPicker({ width: 80, height: 24 }, warning);
    for (const height of [24, 16]) {
      for (const width of [36, 44, 50, 60, 100]) {
        vt.resize(width, height);
        await vt.waitForRender();
        for (const press of ['', DOWN, DOWN, DOWN]) {
          if (press !== '') vt.sendInput(press);
          await vt.waitForRender();
          const shown = dialogRows();
          const size = `${String(width)}x${String(height)}\n${shown.join('\n')}`;
          expect(shown.length, size).toBeLessThanOrEqual(height - 2);
          expect(shown.filter((r) => r.startsWith('│ ▪ ')), size).toHaveLength(1);
          for (const text of ['Select a model', 'Search models', ' High ', '↑↓ select', '←→ effort', 'tab provider', ' Session only ', ' Apply ↵ ']) {
            expect(shown.join('\n'), size).toContain(text);
          }
        }
      }
    }

    state.ui.stop();
  });

  it('keeps a clicked model in view when its efforts take rows from the list', async () => {
    const { state, vt, dialogRows } = await openEffortPicker({ width: 44, height: 24 });
    vt.sendInput(DOWN);
    await vt.waitForRender();
    const list = dialogRows().filter((r) => /GPT-5|Model \d/.test(r));
    const last = list.findLast((r) => /Model [2468]/.test(r))!;
    const name = /Model \d/.exec(last)![0];
    expect(list.slice(list.indexOf(last)).length).toBeLessThanOrEqual(2);
    const at = findOnScreen(rows(vt), name);
    clickAt(vt, at.x + 1, at.y);
    await vt.waitForRender();
    expect(dialogRows().filter((r) => r.startsWith('│ ▪ '))).toEqual([expect.stringContaining(name)]);

    state.ui.stop();
  });

  it('cuts a model name that is too long, and keeps the provider name', async () => {
    const longModel = 'Meta: Llama 4 Maverick 17B 128E Instruct FP8 (extended context, free)';
    const { state, vt, modelRows } = await openGatewayPicker('Example Cloud Inference Gateway Europe', {
      current: makeModel('GPT-5.5', 'openai'),
      openai: makeModel(longModel, 'openai'),
      openrouter: makeModel(longModel, 'openrouter'),
      gateway: makeModel(longModel, 'gateway'),
    });
    const cutProvider = /^Meta: .*… {2}Example Cloud .*…$/;
    const wholeProvider = /^Meta: .*… {2}Example Cloud Inference Gateway Europe$/;
    for (const [columns, gateway] of [
      [44, cutProvider],
      [60, cutProvider],
      [100, wholeProvider],
      [130, wholeProvider],
    ] as const) {
      vt.resize(columns, 30);
      await vt.waitForRender();
      expect(modelRows()).toEqual([
        expect.stringMatching(/^GPT-5\.5 .* {2}openai$/),
        expect.stringMatching(/^Meta: .*… {2}openai$/),
        expect.stringMatching(/^Meta: .*… {2}openrouter$/),
        expect.stringMatching(gateway),
      ]);
    }

    state.ui.stop();
  });

  it.each([
    {
      provider: 'openrouter',
      shown: [
        [60, /^Meta: .*… {2}● current +openrouter$/],
        [44, /^Meta: .*… {2}● current +openrouter$/],
        [40, /^Met… {2}● current +openrouter$/],
        [36, /^Met… {2}● current +openr…$/],
        [100, /^Meta: Llama 4 Maverick 17B 128E Instruct {2}● current +openrouter$/],
      ],
    },
    {
      provider: 'Example Cloud Inference Gateway Europe',
      shown: [
        [60, /^Met… {2}● current +Example Cloud .*…$/],
        [44, /^Met… {2}● current +Example Cloud…$/],
        [36, /^Met… {2}● current +Examp…$/],
        [100, /^Meta: .*… {2}● current +Example Cloud Inference Gateway Europe$/],
      ],
    },
  ] as const)('cuts a long current model name before its mark and the provider $provider', async ({ provider, shown }) => {
    const { state, vt, modelRows } = await openGatewayPicker(provider, {
      current: makeModel('Meta: Llama 4 Maverick 17B 128E Instruct', 'gateway'),
      other: makeModel('GPT-5.5', 'openai'),
    });
    for (const [columns, row] of shown) {
      vt.resize(columns, 30);
      await vt.waitForRender();
      expect(modelRows()[0]).toMatch(row);
      expect(modelRows()[1]).toMatch(/^GPT-5\.5 +openai$/);
    }

    vt.resize(44, 30);
    vt.sendInput('\t');
    await settle(vt, (s) => s.every((r) => !r.includes('GPT-5.5')));
    expect(modelRows()[0]).toMatch(/^Meta: Llama .*… {2}● current$/);

    state.ui.stop();
  });

  it('keeps the Chinese mark of the current model whole beside a long name', async () => {
    setLocale('zh');
    const { state, vt, modelRows } = await openGatewayPicker('openrouter', {
      current: makeModel('Meta: Llama 4 Maverick 17B 128E Instruct', 'gateway'),
      other: makeModel('GPT-5.5', 'openai'),
    });
    for (const columns of [60, 44, 40, 36]) {
      vt.resize(columns, 30);
      await vt.waitForRender();
      expect(modelRows()[0]).toMatch(/^Met.*… {2}● 当前 +openr/);
    }
    state.ui.stop();
  });

  it('keeps header, at least 2 model rows, Thinking pills, Session only, and Apply visible on short 60x20 and 60x16 terminals with warning and 10 providers', async () => {
    const { state, dom, vt } = await startDomHost({ width: 60, height: 20 });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
      warning: MODEL_SWITCH_CACHE_WARNING.en,
      allowSessionOnly: true,
    });
    const selected = selectionsOf(dialog);

    const screen20 = await settle(
      vt,
      (s) => s.some((r) => r.includes('Select a model')) && s.some((r) => r.includes('Apply ↵')),
    );
    const box20 = locateDialogBox(screen20);
    expect(box20.height).toBeLessThanOrEqual(18);
    const joined20 = screen20.join('\n');
    expect(joined20).toContain('Select a model');
    expect(joined20).toContain('Switching models invalidates');
    expect(joined20).toContain(' All ');
    expect(joined20).toContain('Thinking  ');
    expect(joined20).toContain(' Off ');
    expect(joined20).toContain(' Max ');
    expect(joined20).toContain(' Session only ');
    expect(joined20).toContain(' Apply ↵ ');
    const visibleModels20 = screen20.filter(
      (r) => r.includes('▪ kimi-k2.5') || r.includes('moonshot-k2-instruct') || r.includes('gpt-5.2-codex'),
    );
    expect(visibleModels20.length).toBeGreaterThanOrEqual(2);

    vt.resize(60, 16);
    const screen16 = await settle(
      vt,
      (s) => {
        try {
          return locateDialogBox(s).height <= 14 && s.some((r) => r.includes('Apply ↵'));
        } catch {
          return false;
        }
      },
    );
    const joined16 = screen16.join('\n');
    expect(joined16).toContain('Select a model');
    expect(joined16).toContain(' All ');
    expect(joined16).toContain('Thinking  ');
    expect(joined16).toContain(' Max ');
    expect(joined16).toContain(' Session only ');
    expect(joined16).toContain(' Apply ↵ ');
    const visibleModels16 = screen16.filter(
      (r) => r.includes('▪ kimi-k2.5') || r.includes('moonshot-k2-instruct'),
    );
    expect(visibleModels16.length).toBeGreaterThanOrEqual(2);

    const sessionPos = findOnScreen(screen16, ' Session only ');
    clickAt(vt, sessionPos.x + 2, sessionPos.y);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));
    expect(selected).toHaveBeenCalledExactlyOnceWith({
      alias: 'managed:kimi-code/kimi-k2.5',
      thinking: 'high',
      scope: 'session',
    });

    state.ui.stop();
  });

  it('synchronizes contrasting CTA/tab foregrounds across dark and light themes while keeping WCAG AA contrast', async () => {
    expect(contrastRatio('#E0E0E0', '#1E1E1E')).toBeGreaterThan(4.5);
    const mixHex = (fg: string, bg: string, alpha: number): string => {
      const f = parseHexColor(fg)!;
      const b = parseHexColor(bg)!;
      const c = (fc: number, bc: number) =>
        Math.round(fc * alpha + bc * (1 - alpha))
          .toString(16)
          .padStart(2, '0');
      return `#${c(f.red, b.red)}${c(f.green, b.green)}${c(f.blue, b.blue)}`;
    };
    expect(contrastRatio(mixHex(darkColors.text, '#1E1E1E', 0.62), '#1E1E1E')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(mixHex(lightColors.text, '#FFFFFF', 0.62), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);

    const { state, dom, vt } = await startDomHost({ width: 100, height: 30, light: false });
    const { models, providers } = buildTenProviderCatalog();

    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers,
      currentValue: 'managed:kimi-code/kimi-k2.5',
      currentThinkingEffort: 'high',
    });
    const darkScreen = await settle(vt, (s) => s.some((r) => r.includes('Apply ↵')));
    const applyPos = findOnScreen(darkScreen, 'Apply ↵');
    const darkApplyCell = vt.getCell(applyPos.x, applyPos.y);
    expect(darkApplyCell.bg).toBe(0x4fa8ff);
    expect(darkApplyCell.fg).toBe(0x000000);
    expect(darkApplyCell.bold).toBe(true);

    applySurfaceColors(dom, true);
    dom.requestRender();
    await vt.waitForRender();

    const lightApplyCell = vt.getCell(applyPos.x, applyPos.y);
    expect(lightApplyCell.bg).toBe(0x1565c0);
    expect(lightApplyCell.fg).toBe(0xffffff);
    expect(lightApplyCell.bold).toBe(true);

    state.ui.stop();
  });

  it('covers /model, /secondary-model, and runModelSelector on TuiDomScreen while keeping TuiAltScreen and TuiMainScreen unchanged', async () => {
    const { state, dom, vt } = await startDomHost({ width: 100, height: 30 });
    state.appState.availableModels = {
      'kimi-1': makeModel('Kimi Primary', 'managed:kimi-code'),
      'kimi-2': makeModel('Kimi Helper', 'managed:kimi-code'),
    };
    state.appState.model = 'kimi-1';
    state.appState.thinkingEffort = 'on';

    const domHost = {
      state,
      authFlow: {
        refreshOAuthProviderModels: vi.fn(async () => undefined),
      },
      harness: {
        auth: { getCachedAccessToken: vi.fn(async () => null) },
        getConfig: vi.fn(async () => ({ providers: {}, secondaryModel: undefined })),
        setConfig: vi.fn(async () => ({})),
      },
      setAppState: vi.fn(),
      mountEditorReplacement: vi.fn(),
      restoreEditor: vi.fn(),
      showStatus: vi.fn(),
      showError: vi.fn(),
      showNotice: vi.fn(),
      track: vi.fn(),
    } as unknown as SlashCommandHost & {
      mountEditorReplacement: ReturnType<typeof vi.fn>;
      showStatus: ReturnType<typeof vi.fn>;
    };

    await showModelPicker(domHost);
    let screen = await settle(
      vt,
      (s) => s.some((r) => r.includes('Select a model')) && s.some((r) => r.includes('▪ Kimi Primary')),
    );
    expect(domHost.mountEditorReplacement).not.toHaveBeenCalled();
    expect(screen.join('\n')).not.toContain(' All ');
    expect(screen.join('\n')).not.toContain('tab provider');
    vt.sendInput(ESC);
    await settle(vt, (s) => !s.some((r) => r.includes('Apply ↵')));

    await handleSecondaryModelCommand(domHost, '');
    screen = await settle(vt, (s) => s.some((r) => r.includes('Select a secondary model (subagents)')));
    expect(domHost.mountEditorReplacement).not.toHaveBeenCalled();
    expect(screen.join('\n')).not.toContain('Thinking  ');
    expect(screen.join('\n')).not.toContain('Session only');
    vt.sendInput(DOWN);
    await settle(vt, (s) => s.some((r) => r.includes('▪ Kimi Helper')));
    vt.sendInput('\r');
    await vi.waitFor(() => {
      expect(domHost.showStatus).toHaveBeenCalled();
    });

    const selectedPromise = runModelSelector(domHost, state.appState.availableModels);
    await settle(vt, (s) => s.some((r) => r.includes('▪ Kimi Primary')));
    vt.sendInput(DOWN);
    await settle(vt, (s) => s.some((r) => r.includes('▪ Kimi Helper')));
    vt.sendInput(RIGHT);
    await vt.waitForRender();
    vt.sendInput('\r');
    await expect(selectedPromise).resolves.toEqual({ alias: 'kimi-2', thinking: 'off' });
    dom.stop();

    const legacyUis = [
      new TuiAltScreen(new VirtualTerminal(100, 30)),
      new TuiMainScreen(new VirtualTerminal(100, 30)),
    ].filter((candidate) => !(candidate instanceof TuiDomScreen));
    expect(legacyUis.length).toBeGreaterThan(0);

    for (const legacyUi of legacyUis) {
      const mountEditorReplacement = vi.fn<SlashCommandHost['mountEditorReplacement']>();
      const legacyHost: SlashCommandHost = {
        ...domHost,
        state: {
          ...state,
          ui: legacyUi,
          activeDialog: null,
        },
        mountEditorReplacement,
      };

      await showModelPicker(legacyHost);
      expect(mountEditorReplacement).toHaveBeenCalledOnce();
      expect(mountEditorReplacement.mock.calls[0]![0]).toBeInstanceOf(TabbedModelSelectorComponent);

      mountEditorReplacement.mockClear();
      void runModelSelector(legacyHost, state.appState.availableModels);
      expect(mountEditorReplacement).toHaveBeenCalledOnce();
      expect(mountEditorReplacement.mock.calls[0]![0]).toBeInstanceOf(ModelSelectorComponent);
    }
  });
});


describe('ModelPickerDialog folded models', () => {
  it('opens More models from the list, expands folded models and selects one', async () => {
    const { state, dom, vt } = await startDomHost({ width: 120, height: 36 });
    const models: Record<string, ModelAlias> = {
      main: makeModel('K3 Flash', 'managed:kimi-code'),
      hidden: makeModel('K3 Legacy', 'managed:kimi-code', { fold: true }),
    };
    const dialog = openModelPickerDialog(dom, state, {
      models,
      providers: { 'managed:kimi-code': { displayName: 'Kimi Code' } },
      currentValue: 'main',
      currentThinkingEffort: 'on',
    });
    const selected = selectionsOf(dialog);

    await settle(vt, (s) => s.some((r) => r.includes('More models (1)')));
    vt.sendInput(`${ESC}[A`);
    const onMoreRow = await settle(vt, (s) => s.some((r) => r.includes('▪ More models (1)')));
    expect(onMoreRow.some((r) => r.includes('↑↓ select · ←→ effort'))).toBe(true);
    expect(onMoreRow.some((r) => r.includes('Thinking'))).toBe(true);

    vt.sendInput('\r');
    const expanded = await settle(vt, (s) => s.some((r) => r.includes('▪ K3 Legacy')));
    expect(expanded.some((r) => r.includes('K3 Legacy') && r.includes('▪'))).toBe(true);

    vt.sendInput(DOWN);
    const onLessRow = await settle(vt, (s) => s.some((r) => r.includes('▪ Less models')));
    expect(onLessRow.some((r) => r.includes('Thinking'))).toBe(true);

    vt.sendInput('\r');
    await settle(vt, (s) => s.some((r) => r.includes('▪ More models (1)')));

    vt.sendInput('\r');
    await settle(vt, (s) => s.some((r) => r.includes('▪ K3 Legacy')));

    vt.sendInput('\r');
    await settle(vt, () => selected.mock.calls.length > 0);
    expect(selected).toHaveBeenCalledOnce();
    expect(selected.mock.calls[0]![0].alias).toBe('hidden');
  });
});

describe('ModelPickerDialog as an element', () => {
  const catalog = Object.fromEntries(
    ['alpha', 'beta', 'gamma'].map((name): [string, ModelAlias] => [
      name,
      { provider: `team-${name}`, model: name, maxContextSize: 100, displayName: `Model ${name}` },
    ]),
  );

  it('shows what its properties are set to while it is open, without sending events', async () => {
    const { state, dom, vt } = await startDomHost({ width: 100, height: 30 });
    try {
      const dialog = openModelPickerDialog(dom, state);
      const events: string[] = [];
      for (const type of ['modelselect', 'close', 'cancel'] as const) {
        dialog.addEventListener(type, () => events.push(type));
      }
      const shows = (text: string) => (rows: string[]) => rows.some((row) => row.includes(text));
      await settle(vt, shows('No matching models'));

      dialog.models = catalog;
      dialog.providers = { 'team-beta': { displayName: 'Team Beta' } } as never;
      dialog.currentValue = 'beta';
      dialog.title = 'Pick a default';
      dialog.warning = 'Switching costs a cache miss.';
      dialog.allowSessionOnly = true;
      let screen = (await settle(vt, shows('Pick a default'))).join('\n');
      expect(screen).toContain('Switching costs a cache miss.');
      expect(screen).toContain('Session only');
      expect(screen).toContain('Team Beta');
      expect(screen).toMatch(/▪ Model beta.*● current/);

      dialog.selectedValue = 'gamma';
      dialog.thinkingControl = false;
      dialog.warning = '';
      dialog.initialTabId = 'team-gamma';
      screen = (await settle(vt, shows('▪ Model gamma'))).join('\n');
      expect(screen).not.toContain('Model alpha');
      expect(screen).not.toContain('Switching costs');
      expect(screen).not.toContain('Thinking');
      expect(events).toEqual([]);
      expect(dialog.selectedValue).toBe('gamma');
      expect(dialog.initialTabId).toBe('team-gamma');
    } finally {
      dom.stop();
    }
  });

  it('leaves Ctrl+C to the selected text of the search, and closes on the next one', async () => {
    const { state, dom, vt } = await startDomHost({ width: 100, height: 30 });
    try {
      const dialog = openModelPickerDialog(dom, state, { models: catalog, currentValue: 'alpha' });
      vt.sendInput('beta');
      await settle(vt, (rows) => rows.some((row) => row.includes('1 / 3')));
      const search = dom.document.activeElement as Input;
      search.setSelectionRange(0, 4);
      vt.sendInput('\u0003');
      await vt.waitForRender();
      expect(dialog.open).toBe(true);
      expect(search.value).toBe('beta');
      search.setSelectionRange(4, 4);
      vt.sendInput('\u0003');
      await settle(vt, () => !dialog.open);
      expect(state.activeDialog).toBeNull();
    } finally {
      dom.stop();
    }
  });
});
