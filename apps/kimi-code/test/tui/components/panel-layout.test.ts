import { globSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ModelAlias, PluginSummary } from '@moonshot-ai/kimi-code-sdk/lite';
import {
  CombinedAutocompleteProvider,
  Container,
  isFocusable,
  resetCapabilitiesCache,
  setCapabilities,
  Text,
  TuiDomScreen,
  type Component,
  type TUI,
} from '@moonshot-ai/pi-tui';
import { TextBlock } from '@moonshot-ai/pi-tui/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { ModelPickerDialog } from '#/tui/components/dialogs/model-picker-dialog';
import { ModelSelectorComponent } from '#/tui/components/dialogs/model-selector';
import { ModelSwitchConfirmDialogComponent } from '#/tui/components/dialogs/model-switch-confirm-dialog';
import { PluginsPanelComponent, type PluginsPanelTabId } from '#/tui/components/dialogs/plugins-selector';
import { ReportDialog } from '#/tui/components/dialogs/report-dialog';
import { SwarmStartPermissionPromptComponent } from '#/tui/components/dialogs/swarm-start-permission-prompt';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { ActivityPaneComponent, LastTurnSummary } from '#/tui/components/panes/activity-pane';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { SurveyPanelComponent } from '#/tui/components/panes/survey-panel';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { setEditorSlot, type TUIState } from '#/tui/tui-state';
import { instant } from '#/tui/utils/turn-timeline';
import type { PluginMarketplaceEntry } from '#/utils/plugin-marketplace';

import { settle, showOnDomHost, type Screen, type Shown } from '../../helpers/element-parity';
import { pngHeader } from '../../helpers/kitty-images';
import {
  apiKeyDialog,
  approvalPanel,
  cacheHint,
  choicePicker,
  effortSelector,
  experiments,
  feedbackDialog,
  goalDialog,
  goalManager,
  goalStart,
  helpPanel,
  mcpSelector,
  previewPicker,
  providerManager,
  questionDialog,
  queuePane,
  registryDialog,
  sessionPicker,
  trustPrompt,
  undoSelector,
  workspaceSelector,
  worktreeForm,
  worktreePanel,
} from '../../helpers/panels';

const WIDTHS = Array.from({ length: 33 }, (_, index) => 30 + index);
const HEIGHTS = [10, 18];
const ROWS_BELOW = [0, 2, 4];
const TEXT = 'Coordinate several agents that work on one task at the same time and report back when every part is done';

const NOTHING: Shown = { render: () => [], invalidate: () => {}, focused: false };

const activeScreens: Screen[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });
});

afterEach(() => {
  while (activeScreens.length > 0) activeScreens.pop()?.state.ui.stop();
  vi.useRealTimers();
  resetCapabilitiesCache();
});

type Mount = (state: TUIState) => readonly Component[];

const inEditorSlot =
  (make: (ui: TUI) => Component): Mount =>
  (state) => {
    const panel = make(state.ui);
    setEditorSlot(state, panel);
    return [panel];
  };

const texts = Array.from({ length: 6 }, (_, index) => TEXT.slice(0, 30 + index * 13));

const INSTALLED = texts.map(
  (description, index): PluginSummary => ({
    id: `plugin-${String(index)}`,
    displayName: `Plugin ${String(index)}`,
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    skillCount: index * 10,
    mcpServerCount: index,
    enabledMcpServerCount: index,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'custom',
    installedAt: '2026-06-01T00:00:00.000Z',
    description,
  }),
);

const MARKET = (['official', 'curated'] as const).flatMap((tier) =>
  texts.map(
    (cliDescription, index): PluginMarketplaceEntry => ({
      id: `${tier}-${String(index)}`,
      displayName: `Entry ${String(index)}`,
      tier,
      version: '1.0.0',
      platforms: ['darwin', 'linux', 'win32'],
      source: 'https://example.test/plugin.zip',
      cliDescription,
    }),
  ),
);

const pluginsOn = (initialTab: PluginsPanelTabId): Mount =>
  inEditorSlot((ui) => {
    const panel = new PluginsPanelComponent({
      installed: INSTALLED,
      initialTab,
      terminalRows: () => ui.terminal.rows,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    panel.setMarketplace(MARKET, 'https://example.test');
    return panel;
  });

const MODELS = Object.fromEntries(
  texts.map((text, index): [string, ModelAlias] => [
    `model-${String(index)}`,
    {
      provider: index % 2 === 0 ? 'one' : 'two',
      model: `model-${String(index)}`,
      maxContextSize: 200_000,
      displayName: text,
      capabilities: ['thinking'],
    },
  ]),
);

const modelOptions = {
  models: MODELS,
  providers: { one: { displayName: 'Provider One' }, two: { displayName: 'Provider Two' } },
  currentValue: 'model-0',
  currentThinkingEffort: 'high',
  onSelect: vi.fn(),
  onCancel: vi.fn(),
};

const domScreen = ({ ui }: TUIState): TuiDomScreen => {
  if (!(ui instanceof TuiDomScreen)) throw new Error('not the new fullscreen');
  return ui;
};

const commandMenu: Mount = (state) => {
  const commands = texts.map((description, index) => ({ name: `command-${String(index)}`, description }));
  state.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(commands, '/tmp'));
  return [];
};

const imagePreview: Mount = (state) => {
  const { placeholder } = state.imageStore.addImage(pngHeader(80, 60), 'image/png', 80, 60);
  state.editor.setText(`${TEXT} ${placeholder}`);
  return [];
};

const rowsAboveTheInput: Mount = (state) => {
  const spinner = new MoonLoader(state.ui, 'moon', undefined, 'Working…');
  const activity = new ActivityPaneComponent({ mode: 'waiting', spinner, tip: TEXT, detail: TEXT });
  const summary = new LastTurnSummary({
    turn: () => ({
      kind: 'ended',
      start: instant(0),
      end: instant(5_000),
      endedAtMs: Date.now(),
      outcome: 'completed',
    }),
  });
  state.activityContainer.addChild(activity);
  state.activityContainer.addChild(summary);
  const { notifyPanel } = state;
  notifyPanel.upsert({ id: 'one', agentId: 'main', time: 0, text: `${TEXT}\n\n- one\n- two\n- three` });
  state.notifyPanelContainer.addChild(notifyPanel);
  const btw = new BtwPanelComponent({
    markdownTheme: createMarkdownTheme(),
    canUseScrollKeys: () => false,
    onPrompt: vi.fn(),
    terminalRows: () => state.ui.terminal.rows,
    fullscreen: true,
  });
  btw.submit('a question');
  btw.appendAnswer(texts.join('\n\n'));
  btw.markDone();
  state.btwPanelContainer.addChild(btw);
  const survey = new SurveyPanelComponent({ phase: 'open' });
  state.surveyContainer.addChild(survey);
  return [spinner, activity, summary, notifyPanel, btw, survey];
};

const startOfASwarm = (): Component =>
  new SwarmStartPermissionPromptComponent({
    onSelect: vi.fn(),
    onCancel: vi.fn(),
    layout: { maxBodyRows: 20 },
  });

const modelSwitch = (): Component =>
  new ModelSwitchConfirmDialogComponent({
    fromModel: 'model-0',
    toModel: 'model-1',
    sessionType: 'old',
    hint: TEXT,
    warning: TEXT,
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

const modelSelector = (): Component =>
  new ModelSelectorComponent({ ...modelOptions, layout: { maxBodyRows: 8 } });

const tabbedModelSelector = (): Component =>
  new TabbedModelSelectorComponent({ ...modelOptions, layout: { maxBodyRows: 8 } });

const modelPicker: Mount = (state) => {
  new ModelPickerDialog(domScreen(state), state, { ...modelOptions, warning: TEXT }).open();
  return [];
};

const report: Mount = (state) => {
  const dialog = new ReportDialog(domScreen(state), state, ['Status', 'Usage']);
  dialog.show([[new TextBlock(texts.join('\n'))], [new TextBlock(TEXT)]]);
  dialog.open();
  return [];
};

const queuedMessages: Mount = (state) => {
  const pane = queuePane();
  state.queueContainer.addChild(pane);
  return [pane];
};

interface MountedPanel {
  readonly panel: string;
  readonly mount: Mount;
  readonly typed?: string;
  readonly shows: string;
}

const PANELS: readonly MountedPanel[] = [
  { panel: '/plugins, installed', mount: pluginsOn('installed'), shows: 'Plugin 0' },
  { panel: '/plugins, official', mount: pluginsOn('official'), shows: 'Entry 0' },
  { panel: '/plugins, third-party', mount: pluginsOn('third-party'), shows: 'Entry 0' },
  { panel: '/plugins, custom', mount: pluginsOn('custom'), shows: 'Enter install' },
  { panel: 'the MCP servers of a plugin', mount: inEditorSlot(mcpSelector), shows: 'server-0' },
  { panel: '/feedback', mount: inEditorSlot(feedbackDialog), shows: 'Enter next' },
  { panel: 'the API key', mount: inEditorSlot(apiKeyDialog), shows: 'Paste the key.' },
  { panel: 'the registry import', mount: inEditorSlot(registryDialog), shows: 'Enter for next field' },
  { panel: 'the goal editor', mount: inEditorSlot(goalDialog), shows: 'Ship it' },
  { panel: 'the queued goals', mount: inEditorSlot(goalManager), shows: 'Queued goal 1' },
  { panel: 'the start of a goal', mount: inEditorSlot(goalStart), shows: 'Enter select' },
  { panel: 'the start of a swarm', mount: inEditorSlot(startOfASwarm), shows: 'Enter select' },
  { panel: 'the worktree form', mount: inEditorSlot(worktreeForm), shows: 'Enter create' },
  { panel: 'the worktrees', mount: inEditorSlot(worktreePanel), shows: 'wt-0' },
  { panel: 'the workspaces', mount: inEditorSlot(workspaceSelector), shows: 'Enter select' },
  { panel: 'the trust prompt', mount: inEditorSlot(trustPrompt), shows: 'Warning 0' },
  { panel: 'a dialog with aligned choices', mount: inEditorSlot(cacheHint), shows: 'Enter select' },
  { panel: 'the providers', mount: inEditorSlot(providerManager), shows: 'team-0' },
  { panel: '/undo', mount: inEditorSlot(undoSelector), shows: 'hello' },
  { panel: 'a choice picker', mount: inEditorSlot(choicePicker), shows: 'Choice 0' },
  { panel: 'a choice picker with a preview', mount: inEditorSlot(previewPicker), shows: 'preview' },
  { panel: '/sessions', mount: inEditorSlot(sessionPicker), shows: 'Second' },
  { panel: '/effort', mount: inEditorSlot(effortSelector), shows: 'Alt+S session-only' },
  { panel: '/lab', mount: inEditorSlot(experiments), shows: 'Feature tower' },
  { panel: '/help', mount: inEditorSlot(helpPanel), shows: '/command-0' },
  { panel: 'a question', mount: inEditorSlot(questionDialog), shows: 'Which runtime?' },
  { panel: 'an approval', mount: inEditorSlot(approvalPanel), shows: 'Approve once' },
  { panel: 'the models', mount: inEditorSlot(modelSelector), shows: 'Coordinate several' },
  { panel: 'the models by provider', mount: inEditorSlot(tabbedModelSelector), shows: 'Provider One' },
  { panel: 'the switch to another model', mount: inEditorSlot(modelSwitch), shows: 'model-0 → model-1' },
  { panel: '/model', mount: modelPicker, shows: 'Provider One' },
  { panel: 'a report', mount: report, shows: 'Usage' },
  { panel: 'the menu of commands', mount: commandMenu, typed: '/', shows: 'command-0' },
  { panel: 'the preview of an image', mount: imagePreview, shows: '╰─────────╯' },
  { panel: 'the queued messages', mount: queuedMessages, shows: 'queued 0' },
  { panel: 'the rows above the input', mount: rowsAboveTheInput, shows: 'How is Kimi doing' },
];

type Constructor = abstract new (...args: never[]) => object;

const CHANGES_AFTER_LAYOUT = ['consumeLayoutChange', 'consumeOverflowChange'];

const withChildren = (component: Component): Component[] => [
  component,
  ...(component instanceof Container ? component.children.flatMap(withChildren) : []),
];

const parentsOf = (type: Constructor): Constructor[] => {
  const parent = Object.getPrototypeOf(type) as Constructor | null;
  return parent?.prototype === undefined ? [] : [parent, ...parentsOf(parent)];
};

describe('a panel that changes itself after a layout', () => {
  const shownTypes = new Set<Constructor>();

  it.each(PANELS)('settles at every size: $panel', async ({ mount, typed, shows }) => {
    const screen = await showOnDomHost(NOTHING, { mount: (state) => setEditorSlot(state, state.editor) });
    activeScreens.push(screen);
    const { state, vt } = screen;
    const below = new Text('', 0, 0);
    state.activityContainer.addChild(below);
    state.ui.setFocus(state.editor);
    const shown = mount(state);
    const focused = shown.find(isFocusable);
    if (focused !== undefined) state.ui.setFocus(focused);
    if (typed !== undefined) vt.sendInput(typed);
    state.ui.requestRender();
    await vi.waitFor(async () => {
      await settle(screen);
      expect(vt.getViewport().join('\n')).toContain(shows);
    });
    for (const component of [...shown, state.footer].flatMap(withChildren)) {
      shownTypes.add(component.constructor as Constructor);
    }

    vt.write = () => {};
    const failures: string[] = [];
    for (const rows of ROWS_BELOW) {
      below.setText('row\n'.repeat(rows).trimEnd());
      for (const height of HEIGHTS) {
        for (const width of WIDTHS) {
          vt.resize(width, height);
          try {
            state.ui.renderNow();
          } catch (error) {
            failures.push(`${String(width)}x${String(height)} with ${String(rows)} more rows: ${String(error)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('is in the list above', async () => {
    const root = resolve(import.meta.dirname, '../../../src/tui/components');
    const modules = await Promise.all(
      globSync('**/*.ts', { cwd: root }).map((file) => import(resolve(root, file)) as Promise<Record<string, unknown>>),
    );
    const types = new Set(
      modules
        .flatMap((module) => Object.values(module))
        .filter(
          (value): value is Constructor =>
            typeof value === 'function' &&
            CHANGES_AFTER_LAYOUT.some((method) => method in ((value.prototype ?? {}) as object)),
        ),
    );
    const bases = new Set([...shownTypes].flatMap(parentsOf));
    const missing = [...types].filter(
      (type) => !bases.has(type) && ![type, ...parentsOf(type)].some((shown) => shownTypes.has(shown)),
    );
    expect(missing.map((type) => type.name)).toEqual([]);
  });
});
