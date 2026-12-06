import { TuiAltScreen, VStack, type Component } from '@moonshot-ai/pi-tui';

import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { TranscriptView } from '#/tui/components/messages/transcript-view';
import { SYSTEM_RENDER_CLOCK } from '#/utils/render-clock';

import { DockSection } from './components/chrome/dock-section';
import { FooterComponent } from './components/chrome/footer';
import { GutterContainer } from './components/chrome/gutter-container';
import { NotifyPanelComponent } from './components/chrome/notify-panel';
import { STATUS_SURFACE_MAX_ROWS } from './components/chrome/status-surface/budget';
import { StatusSurfaceComponent } from './components/chrome/status-surface/index';
import { ApprovalRegion } from './components/chrome/status-surface/regions/approval-region';
import { StatsRegion } from './components/chrome/status-surface/regions/stats-region';
import { SuperAgentRegion } from './components/chrome/status-surface/regions/superagent-region';
import { UpdatesRegion } from './components/chrome/status-surface/regions/updates-region';
import { CustomEditor } from './components/editor/custom-editor';
import { StatusMessageComponent } from './components/messages/status-message';
import { BtwPanelComponent } from './components/panes/btw-panel';
import { DEFAULT_MARKDOWN_CONFIG, DEFAULT_TUI_CONFIG, resolveWheelScrollLines } from './config';
import { CHROME_GUTTER } from './constant/rendering';
import type { SessionsScope } from './components/dialogs/session-picker';
import type { TUIState } from './state';
import { currentTheme } from './theme';
import { TuiRendererSession } from './tui-renderer';
import { INITIAL_LIVE_PANE, type KimiTUIOptions } from './types';
import { DiagnosticTerminal } from './utils/diagnostic-terminal';
import {
  setMarkdownAltScreenActive,
  setMarkdownMermaidMode,
  setMarkdownRenderLatex,
  setMarkdownRenderRequester,
} from './utils/markdown-options';
import { createTerminalState } from './utils/terminal-state';

export type { TUIState } from './state';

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

  constructor(footer: FooterComponent, dockSlots: readonly DockSlotContainer[] = []) {
    this.footerWrap = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
    this.footerWrap.addChild(footer);
    this.dockSlots = dockSlots;
  }

  mount(state: TUIState): void {
    this.disposeLayoutEffect?.();
    this.disposeLayoutEffect = undefined;

    const slotted = editorSlotComponent(state);
    const fullscreen = state.ui instanceof TuiAltScreen;
    setMarkdownAltScreenActive(fullscreen);
    state.footer.setRunningFullscreen(fullscreen);
    for (const child of state.btwPanelContainer.children) {
      if (child instanceof BtwPanelComponent) child.setFullscreen(fullscreen);
    }
    const slotGutter = fullscreen ? 0 : CHROME_GUTTER;
    for (const slot of this.dockSlots) {
      slot.setGutter(slotGutter);
    }

    if (state.ui instanceof TuiAltScreen) {
      const ui = state.ui;
      const fullscreenView = new TranscriptView(state.transcriptContainer);
      const dockContainer = new VStack();
      dockContainer.addChild(state.activityContainer, { shrink: 1, minSize: 0, maxSize: 6 });
      dockContainer.addChild(state.statusSurfaceContainer, {
        shrink: 1,
        minSize: 0,
        maxSize: STATUS_SURFACE_MAX_ROWS,
      });
      dockContainer.addChild(state.queueContainer, { shrink: 1, minSize: 0, maxSize: 8 });
      dockContainer.addChild(state.btwPanelContainer, { shrink: 1, minSize: 0, maxSize: 18 });
      dockContainer.addChild(state.surveyContainer, { shrink: 1, minSize: 0, maxSize: 5 });
      dockContainer.addChild(state.backgroundTasksMiniContainer, {
        shrink: 1,
        minSize: 0,
        maxSize: () => Math.floor(state.terminal.rows * 0.5),
      });
      const editorSlot = new VStack();
      editorSlot.addChild(state.editorContainer, EDITOR_SLOT_ENTRY);
      dockContainer.addChild(editorSlot, EDITOR_SLOT_ENTRY);
      if (this.footerMounted) {
        dockContainer.addChild(this.footerWrap, { shrink: 1, minSize: 1 });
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
      this.disposeLayoutEffect = ui.addLayoutEffect(() => {
        if (ui.getLayoutRoot() !== root) return;
        const stickyChanged = fullscreenView.updateStickyMessage();
        let dockOverflowChanged = state.notifyPanel.consumeOverflowChange();
        for (const child of state.btwPanelContainer.children) {
          if (child instanceof BtwPanelComponent && child.consumeOverflowChange()) {
            dockOverflowChanged = true;
          }
        }
        const activePanel = editorSlotComponent(state);
        if (activePanel instanceof DockSection && activePanel.consumeOverflowChange()) {
          dockOverflowChanged = true;
        }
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
    state.ui.addChild(state.backgroundTasksMiniContainer);
    state.ui.addChild(state.statusSurfaceContainer);
    state.ui.addChild(state.queueContainer);
    state.ui.addChild(state.btwPanelContainer);
    state.ui.addChild(state.surveyContainer);
    state.ui.addChild(state.editorContainer);
    if (this.footerMounted) {
      state.ui.addChild(this.footerWrap);
    }
  }

  mountFooter(state: TUIState): void {
    if (this.footerMounted) return;
    this.footerMounted = true;
    const dock = state.dockContainer;
    if (dock === undefined) {
      state.ui.addChild(this.footerWrap);
      return;
    }
    dock.addChild(this.footerWrap, { shrink: 1, minSize: 1 });
  }
}

export function createTUIState(options: KimiTUIOptions): TUIState {
  const initialAppState = options.initialAppState;
  const theme = currentTheme;

  const terminal = new DiagnosticTerminal();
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
  });
  const ui = rendererSession.ui;

  setMarkdownRenderRequester(() => {
    ui.requestRender(true);
  });

  const transcriptContainer = new TranscriptContainer(CHROME_GUTTER, CHROME_GUTTER, ui);
  let diagnosticNotice: StatusMessageComponent | undefined;
  terminal.onDiagnostic = (message) => {
    if (diagnosticNotice === undefined) {
      diagnosticNotice = new StatusMessageComponent(message, 'warning');
    } else {
      diagnosticNotice.updateContent(message);
    }
    if (!transcriptContainer.children.includes(diagnosticNotice)) {
      transcriptContainer.addChild(diagnosticNotice);
    }
    ui.requestRender();
  };
  const activityContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  const backgroundTasksMiniContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  const notifyPanelContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  const notifyPanel = new NotifyPanelComponent(
    () => terminal.rows,
    () => ui.requestRender(),
  );
  // One status strip above the editor, holding the mid-turn updates and (when
  // it arrives) an approval. The surface owns the budget, the focus and the
  // mouse routing for both. Folded, the approval takes the left column and the
  // updates box the right; unfolding claims the full band because the body is
  // the diff.
  const statusSurface = new StatusSurfaceComponent({
    terminalRows: () => terminal.rows,
    onRequestRender: () => ui.requestRender(),
  });
  const updatesRegion = new UpdatesRegion(notifyPanel);
  // The stats column is the only renderer of the session totals; it is built
  // by the same segment builder the footer used before its second line stopped
  // carrying them.
  const statsRegion = new StatsRegion();
  const superAgentRegion = new SuperAgentRegion();
  // The approval region renders the panel the dialog host builds for each
  // request, so it holds no panel of its own until one arrives.
  const approvalRegion = new ApprovalRegion();
  // The stats readout, the SuperAgent line and a pending approval all declare
  // the left column, so they stack in one band when there is no updates box,
  // and the surface widens that column to the whole band because there is no
  // right half to split against. The updates box takes the right column
  // whenever the left one has anything in it.
  const approvalPresent = (): boolean => !approvalRegion.isEmpty();
  updatesRegion.setSiblingProbe(
    () => !statsRegion.isEmpty() || approvalPresent() || !superAgentRegion.isEmpty(),
  );
  statusSurface.setRegion(statsRegion);
  statusSurface.setRegion(superAgentRegion);
  statusSurface.setRegion(updatesRegion);
  statusSurface.setRegion(approvalRegion);
  const statusSurfaceContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  statusSurfaceContainer.addChild(statusSurface);
  const queueContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  const btwPanelContainer = new DockSlotContainer();
  const surveyContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  const editorContainer = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  const editor = new CustomEditor(ui, {
    disablePasteBurst: initialAppState.disablePasteBurst ?? DEFAULT_TUI_CONFIG.disablePasteBurst,
  });
  const footer = new FooterComponent(
    { ...initialAppState },
    () => {
      ui.requestRender();
    },
    SYSTEM_RENDER_CLOCK,
    initialMode === 'fullscreen',
  );
  // The strip owns the session readout as soon as it has numbers; the footer
  // keeps its context readout only for the window before that, so the same
  // figure is never on screen twice.
  footer.setStatsShownProbe(() => !statsRegion.isEmpty());

  const layoutShell = new TuiLayoutShell(footer, [btwPanelContainer]);

  const state: TUIState = {
    ui,
    rendererSession,
    layoutShell,
    terminal,
    transcriptContainer,
    transcriptView: undefined,
    activityContainer,
    backgroundTasksMiniContainer,
    statusSurface,
    statusSurfaceContainer,
    notifyPanelContainer,
    notifyPanel,
    updatesRegion,
    statsRegion,
    superagentRegion: superAgentRegion,
    approvalRegion,
    queueContainer,
    btwPanelContainer,
    surveyContainer,
    editorContainer,
    editorSlot: undefined,
    dockContainer: undefined,
    editor,
    footer,
    theme,
    appState: { ...initialAppState },
    startupState: 'pending',
    livePane: { ...INITIAL_LIVE_PANE },
    transcriptEntries: [],
    terminalState: createTerminalState(),
    renderClock: SYSTEM_RENDER_CLOCK,
    activitySpinner: null,
    sessions: [],
    loadingSessions: false,
    sessionsNextCursor: undefined,
    sessionsLoadingMore: false,
    sessionsScope: 'cwd' as SessionsScope,
    activeDialog: null,
    editorReplacementMounted: false,
    tasksBrowser: undefined,
    tasksBrowserMini: undefined,
    externalEditorRunning: false,
    queuedMessages: [],
    queuedMessageDispatchPending: false,
    swarmModeEntry: undefined,
    helloWorldModeEntry: undefined,
  };
  layoutShell.mount(state);
  return state;
}

export function mountFooter(state: TUIState): void {
  state.layoutShell.mountFooter(state);
}

// The editor never shrinks below its 3 rows (top border / input / bottom
// border), and neither does whatever stands in for it.
const EDITOR_SLOT_ENTRY = { shrink: 1, minSize: 3 } as const;

/**
 * Show `component` where the editor sits. A docked section (fullscreen) joins
 * the layout directly so its body can scroll; anything else goes through
 * `editorContainer`, which pads it like the rest of the chrome.
 */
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

/** What stands where the editor sits: the editor itself or a panel that replaced it. */
export function editorSlotComponent(
  state: Pick<TUIState, 'editorContainer' | 'editorSlot'>,
): Component | undefined {
  const slotted = state.editorSlot?.children[0];
  return slotted === undefined || slotted === state.editorContainer
    ? state.editorContainer.children[0]
    : slotted;
}
