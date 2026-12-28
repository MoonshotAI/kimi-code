import {
  Container,
  ProcessTerminal,
  type Component,
  isViewportTUI,
  TuiDomScreen,
  VStack,
  type TUI,
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, setLegacyUserSelect } from '@moonshot-ai/pi-tui/dom';

import { getEarlyInput } from '#/early-input/slot';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { TranscriptView } from '#/tui/components/messages/transcript-view';

import { DockSection } from './components/chrome/dock-section';
import { FooterComponent } from './components/chrome/footer';
import { GutterContainer, UserSelectGutter } from './components/chrome/gutter-container';
import type { MoonLoader, SpinnerStyle } from './components/chrome/moon-loader';
import { NotifyPanelComponent } from './components/chrome/notify-panel';
import { BtwPanelComponent } from './components/panes/btw-panel';
import { QueuePaneComponent } from './components/panes/queue-pane';
import type { SessionRow, SessionsScope } from './components/dialogs/session-picker';
import { CompletionMenu } from './components/editor/completion-menu';
import { Composer } from './components/editor/composer';
import { CustomEditor } from './components/editor/custom-editor';
import { ImagePreview } from './components/editor/image-preview';
import { PromptHistory } from './components/editor/prompt-history';
import { replacePromptInput, type PromptInput } from './components/editor/prompt-input';
import { DEFAULT_MARKDOWN_CONFIG, DEFAULT_TUI_CONFIG, resolveWheelScrollLines } from './config';
import { CHROME_GUTTER, DOCK_QUEUE_ROWS, DOCK_UPDATES_ROWS } from './constant/rendering';
import type { TasksBrowserState } from './controllers/tasks-browser';
import { currentTheme, type Theme } from './theme';
import { documentTheme } from './theme/dom-color';
import { TuiRendererSession } from './tui-renderer';
import {
  INITIAL_LIVE_PANE,
  type AppState,
  type KimiTUIOptions,
  type LivePaneState,
  type QueuedMessage,
  type ScheduledCompaction,
  type TranscriptEntry,
  type TUIStartupState,
} from './types';
import { copyWithToast } from './utils/copy-selection';
import { ImageAttachmentStore } from './utils/image-attachment-store';
import {
  setMarkdownAltScreenActive,
  setMarkdownMermaidMode,
  setMarkdownRenderLatex,
  setMarkdownRenderRequester,
} from './utils/markdown-options';
import { createTerminalState, type TerminalState } from './utils/terminal-state';

const EDITOR_SLOT_ENTRY = { shrink: 1, minSize: 3 } as const;

class DockSlotContainer extends VStack {
  private gutter = 0;

  setGutter(gutter: number): void {
    if (this.gutter === gutter) return;
    this.gutter = gutter;
    this.invalidate();
  }

  override render(width: number): string[] {
    if (this.gutter === 0) return super.render(width);
    const inner = Math.max(1, width - this.gutter * 2);
    const lead = ' '.repeat(this.gutter);
    return super.render(inner).map((line) => `${lead}${line}`);
  }
}

export class TuiLayoutShell {
  private readonly footerWrap: GutterContainer;
  private readonly dockSlots: readonly DockSlotContainer[];
  private footerMounted = false;
  private disposeLayoutEffect: (() => void) | undefined;
  private completionMenu: CompletionMenu | undefined;
  private imagePreview: ImagePreview | undefined;
  private stopMessageJumps: (() => void) | undefined;
  private stopFollowingScroll: (() => void) | undefined;

  constructor(footer: FooterComponent, dockSlots: readonly DockSlotContainer[] = []) {
    this.footerWrap = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'none');
    this.footerWrap.addChild(footer);
    this.dockSlots = dockSlots;
  }

  mount(state: TUIState): void {
    this.disposeLayoutEffect?.();
    this.disposeLayoutEffect = undefined;
    this.completionMenu?.remove();
    this.completionMenu = undefined;
    this.imagePreview?.remove();
    this.imagePreview = undefined;
    this.stopMessageJumps?.();
    this.stopMessageJumps = undefined;
    this.stopFollowingScroll?.();
    this.stopFollowingScroll = undefined;

    const slotted = this.swapEditor(state, editorSlotComponent(state));
    const fullscreen = isViewportTUI(state.ui);
    setMarkdownAltScreenActive(fullscreen);
    state.footer.setRunningFullscreen(fullscreen);
    state.queuePane.setLayout(fullscreen ? { maxBodyRows: DOCK_QUEUE_ROWS } : undefined);
    state.notifyPanel.setLayout(
      fullscreen
        ? { maxBodyRows: DOCK_UPDATES_ROWS, screenRows: () => state.ui.terminal.rows }
        : undefined,
    );
    for (const child of state.btwPanelContainer.children) {
      if (child instanceof BtwPanelComponent) child.setFullscreen(fullscreen);
    }
    const slotGutter = fullscreen ? 0 : CHROME_GUTTER;
    for (const slot of this.dockSlots) {
      slot.setGutter(slotGutter);
    }

    if (isViewportTUI(state.ui)) {
      const ui = state.ui;
      const fullscreenView = new TranscriptView(state.transcriptContainer);
      const dockContainer = new VStack();
      dockContainer.addChild(state.activityContainer, { shrink: 1, minSize: 0 });
      dockContainer.addChild(state.notifyPanelContainer, { shrink: 1, minSize: 0 });
      const unlessBlocked = (): boolean => !isBlockingPromptPending(state);
      dockContainer.addChild(state.queueContainer, { shrink: 1, minSize: 0, visible: unlessBlocked });
      dockContainer.addChild(state.btwPanelContainer, {
        shrink: 1,
        minSize: 0,
        visible: unlessBlocked,
      });
      dockContainer.addChild(state.surveyContainer, { shrink: 0, minSize: 0 });
      const editorSlot = new VStack();
      setLegacyUserSelect(editorSlot, 'contain');
      editorSlot.addChild(state.editorContainer, EDITOR_SLOT_ENTRY);
      dockContainer.addChild(editorSlot, EDITOR_SLOT_ENTRY);
      if (this.footerMounted) {
        this.attachFooterToDock(dockContainer, state);
      }
      const root = new VStack();
      root.addChild(fullscreenView, { basis: 0, grow: 1, shrink: 1, minSize: 1 });
      root.addChild(dockContainer, { basis: 'auto', grow: 0, shrink: 1, minSize: 1 });
      state.transcriptView = fullscreenView;
      state.dockContainer = dockContainer;
      state.editorSlot = editorSlot;
      if (slotted !== undefined) {
        setEditorSlot(state, slotted);
      }
      ui.clear();
      ui.setLayoutRoot(root);
      if (ui instanceof TuiDomScreen && state.editor instanceof Composer) {
        this.completionMenu = new CompletionMenu({
          editor: state.editor,
          anchor: state.editor[DOM_ELEMENT](),
        });
        this.imagePreview = new ImagePreview({
          composer: state.editor,
          attachments: state.imageStore,
        });
        ui.document.root.append(this.completionMenu, this.imagePreview);
      }
      if (ui instanceof TuiDomScreen) {
        this.stopMessageJumps = fullscreenView.listenForMessageJumps(ui);
        this.stopFollowingScroll = fullscreenView.followScroll(ui);
      }
      this.disposeLayoutEffect = ui.addLayoutEffect(() => {
        if (ui.getLayoutRoot() !== root) return;
        if (ui instanceof TuiDomScreen) ui.document.theme = documentTheme(currentTheme.palette);
        state.transcriptContainer.syncAfterLayout();
        const stickyChanged = !(ui instanceof TuiDomScreen) && fullscreenView.updateStickyMessage();
        const dockOverflowChanged = consumeDockOverflowChange(state, this.footerWrap);
        if (stickyChanged || dockOverflowChanged) ui.requestRender();
      });
      return;
    }

    state.transcriptView = undefined;
    state.dockContainer = undefined;
    state.editorSlot = undefined;
    if (slotted !== undefined) {
      setEditorSlot(state, slotted);
    }
    state.ui.clear();
    state.ui.addChild(state.transcriptContainer);
    state.ui.addChild(state.activityContainer);
    state.ui.addChild(state.notifyPanelContainer);
    state.ui.addChild(state.queueContainer);
    state.ui.addChild(state.btwPanelContainer);
    state.ui.addChild(state.surveyContainer);
    state.ui.addChild(state.editorContainer);
    if (this.footerMounted) {
      state.ui.addChild(this.footerWrap);
    }
  }

  private swapEditor(state: TUIState, slotted: Component | undefined): Component | undefined {
    const previous = state.editor;
    const onDomScreen = state.ui instanceof TuiDomScreen;
    if (onDomScreen === previous instanceof Composer) return slotted;
    state.editor = createPromptInput(state);
    replacePromptInput(previous, state.editor);
    return slotted === previous ? state.editor : slotted;
  }

  mountFooter(state: TUIState): void {
    if (this.footerMounted) return;
    this.footerMounted = true;
    const dock = state.dockContainer;
    if (dock === undefined) {
      state.ui.addChild(this.footerWrap);
      return;
    }
    this.attachFooterToDock(dock, state);
  }

  private attachFooterToDock(dock: VStack, state: TUIState): void {
    dock.addChild(this.footerWrap, {
      shrink: 1,
      minSize: 1,
      visible: () => !isBlockingPromptPending(state),
    });
  }
}

export interface TUIState {
  ui: TUI;
  readonly rendererSession: TuiRendererSession;
  readonly layoutShell: TuiLayoutShell;
  terminal: ProcessTerminal;
  transcriptContainer: TranscriptContainer;
  transcriptView?: TranscriptView;
  activityContainer: Container;
  notifyPanelContainer: Container;
  notifyPanel: NotifyPanelComponent;
  queueContainer: Container;
  queuePane: QueuePaneComponent;
  btwPanelContainer: Container;
  surveyContainer: Container;
  editorContainer: Container;
  dockContainer: VStack | undefined;
  editorSlot: VStack | undefined;
  footer: FooterComponent;
  editor: PromptInput;
  readonly promptHistory: PromptHistory;
  readonly imageStore: ImageAttachmentStore;
  theme: Theme;
  appState: AppState;
  startupState: TUIStartupState;
  livePane: LivePaneState;
  transcriptEntries: TranscriptEntry[];
  terminalState: TerminalState;
  activitySpinner: { instance: MoonLoader; style: SpinnerStyle } | null;
  sessions: SessionRow[];
  loadingSessions: boolean;
  sessionsNextCursor: string | undefined;
  sessionsLoadingMore: boolean;
  sessionsScope: SessionsScope;
  activeDialog:
    | 'session-picker'
    | 'help'
    | 'trust-prompt'
    | 'cache-hint'
    | 'model-switch-confirm'
    | 'goal-start'
    | 'report'
    | 'model'
    | null;
  editorReplacementMounted: boolean;
  tasksBrowser: TasksBrowserState | undefined;
  externalEditorRunning: boolean;
  queuedMessages: QueuedMessage[];
  scheduledCompaction: ScheduledCompaction | undefined;
  queuedMessageDispatchPending: boolean;
  swarmModeEntry: 'manual' | 'task' | undefined;
}

export function createTUIState(options: KimiTUIOptions): TUIState {
  const initialAppState = options.initialAppState;
  const theme = currentTheme;

  const early = getEarlyInput();
  const terminal = early?.isShown === true ? early.terminal : new ProcessTerminal();
  setMarkdownRenderLatex(initialAppState.renderLatex ?? DEFAULT_TUI_CONFIG.renderLatex ?? true);
  setMarkdownMermaidMode(initialAppState.markdown?.mermaid ?? DEFAULT_MARKDOWN_CONFIG.mermaid);
  const initialMode =
    (options.resolvedTuiMode ?? initialAppState.tuiMode) === 'fullscreen' ? 'fullscreen' : 'regular';
  const rendererSession = new TuiRendererSession({
    terminal,
    initialMode,
    copyOnSelect: (initialAppState.copyOnSelect ?? DEFAULT_TUI_CONFIG.copyOnSelect) !== false,
    wheelScrollLines: resolveWheelScrollLines(initialAppState.wheelScrollLines),
    animationFrameRate: options.animationFrameRate,
    tuiDom: options.tuiDom,
  });
  const ui = rendererSession.ui;

  setMarkdownRenderRequester(() => {
    ui.requestRender(true);
  });

  const transcriptContainer = new TranscriptContainer(CHROME_GUTTER, CHROME_GUTTER, ui);
  const activityContainer = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'none');
  const queueContainer = new DockSlotContainer();
  setLegacyUserSelect(queueContainer, 'contain');
  const queuePane = new QueuePaneComponent();
  const notifyPanelContainer = new DockSlotContainer();
  setLegacyUserSelect(notifyPanelContainer, 'contain');
  const notifyPanel = new NotifyPanelComponent();
  const btwPanelContainer = new DockSlotContainer();
  setLegacyUserSelect(btwPanelContainer, 'contain');
  const surveyContainer = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'none');
  const editorContainer = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'contain');
  const imageStore = new ImageAttachmentStore();
  const promptHistory = new PromptHistory();
  const editor = createPromptInput({ ui, promptHistory, imageStore, appState: initialAppState });
  const footer = new FooterComponent(
    { ...initialAppState },
    () => {
      ui.requestRender();
    },
    initialMode === 'fullscreen',
    (text) => copyWithToast(ui, text),
  );
  const layoutShell = new TuiLayoutShell(footer, [
    notifyPanelContainer,
    queueContainer,
    btwPanelContainer,
  ]);

  const state: TUIState = {
    ui,
    rendererSession,
    layoutShell,
    terminal,
    transcriptContainer,
    transcriptView: undefined,
    activityContainer,
    notifyPanelContainer,
    notifyPanel,
    queueContainer,
    queuePane,
    btwPanelContainer,
    surveyContainer,
    editorContainer,
    dockContainer: undefined,
    editorSlot: undefined,
    editor,
    promptHistory,
    imageStore,
    footer,
    theme,
    appState: { ...initialAppState },
    startupState: 'pending',
    livePane: { ...INITIAL_LIVE_PANE },
    transcriptEntries: [],
    terminalState: createTerminalState(),
    activitySpinner: null,
    sessions: [],
    loadingSessions: false,
    sessionsNextCursor: undefined,
    sessionsLoadingMore: false,
    sessionsScope: 'cwd',
    activeDialog: null,
    editorReplacementMounted: false,
    tasksBrowser: undefined,
    externalEditorRunning: false,
    queuedMessages: [],
    scheduledCompaction: undefined,
    queuedMessageDispatchPending: false,
    swarmModeEntry: undefined,
  };
  layoutShell.mount(state);
  return state;
}

function createPromptInput({
  ui,
  promptHistory: history,
  imageStore: attachments,
  appState,
}: Pick<TUIState, 'ui' | 'promptHistory' | 'imageStore' | 'appState'>): PromptInput {
  const disablePasteBurst = appState.disablePasteBurst ?? DEFAULT_TUI_CONFIG.disablePasteBurst;
  return ui instanceof TuiDomScreen
    ? new Composer(ui, { disablePasteBurst, history, attachments })
    : new CustomEditor(ui, { disablePasteBurst, history });
}

export function mountFooter(state: TUIState): void {
  state.layoutShell.mountFooter(state);
}

export function setEditorSlot(
  state: Pick<TUIState, 'editorContainer' | 'editorSlot'>,
  component: Component,
): void {
  const { editorContainer, editorSlot } = state;
  editorContainer.clear();
  if (editorSlot === undefined) {
    editorContainer.addChild(component);
    return;
  }
  editorSlot.clear();
  if (component instanceof DockSection && component.layout !== undefined) {
    editorSlot.addChild(component, EDITOR_SLOT_ENTRY);
    return;
  }
  editorContainer.addChild(component);
  editorSlot.addChild(editorContainer, EDITOR_SLOT_ENTRY);
}

export function invalidateThemedContent(
  state: Pick<TUIState, 'transcriptContainer' | 'editorContainer' | 'editorSlot'>,
): void {
  state.transcriptContainer.invalidate();
  editorSlotComponent(state)?.invalidate();
}

export function editorSlotComponent(
  state: Pick<TUIState, 'editorContainer' | 'editorSlot'>,
): Component | undefined {
  const slotted = state.editorSlot?.children[0];
  return slotted === undefined || slotted === state.editorContainer
    ? state.editorContainer.children[0]
    : slotted;
}

export function isBlockingPromptPending(state: Pick<TUIState, 'livePane' | 'activeDialog'>): boolean {
  return (
    state.livePane.pendingApproval !== null ||
    state.livePane.pendingQuestion !== null ||
    state.activeDialog === 'goal-start'
  );
}

function consumeDockOverflowChange(
  state: Pick<
    TUIState,
    | 'activityContainer'
    | 'activitySpinner'
    | 'notifyPanel'
    | 'queuePane'
    | 'btwPanelContainer'
    | 'surveyContainer'
    | 'editorContainer'
    | 'editorSlot'
    | 'footer'
  >,
  footerWrap: Container,
): boolean {
  let changed = state.notifyPanel.consumeOverflowChange();
  if (state.queuePane.consumeOverflowChange()) changed = true;
  if (state.footer.consumeLayoutChange()) changed = true;
  for (const child of footerWrap.children) {
    if (child !== state.footer && consumesLayoutChange(child) && child.consumeLayoutChange()) {
      changed = true;
    }
  }
  for (const child of state.activityContainer.children) {
    if (consumesLayoutChange(child) && child.consumeLayoutChange()) changed = true;
  }
  if (state.activitySpinner !== null && state.activitySpinner.instance.consumeLayoutChange()) {
    changed = true;
  }
  for (const child of state.btwPanelContainer.children) {
    if (child instanceof BtwPanelComponent && child.consumeOverflowChange()) changed = true;
  }
  for (const child of state.surveyContainer.children) {
    if (consumesLayoutChange(child) && child.consumeLayoutChange()) changed = true;
  }
  const active = editorSlotComponent(state);
  if (active instanceof DockSection && active.consumeOverflowChange()) changed = true;
  if (consumesLayoutChange(active) && active.consumeLayoutChange()) changed = true;
  return changed;
}

interface LayoutChangeConsumer {
  consumeLayoutChange(): boolean;
}

function consumesLayoutChange(component: Component | undefined): component is Component & LayoutChangeConsumer {
  return component !== undefined && 'consumeLayoutChange' in component;
}
