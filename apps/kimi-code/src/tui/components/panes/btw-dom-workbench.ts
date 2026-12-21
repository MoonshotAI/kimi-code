import {
  isKeyRelease,
  isKeyRepeat,
  Key,
  matchesKey,
  VStack,
  visibleWidth,
  type Component,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  ScrollView,
  SplitPane,
  TextArea,
  TextBlock,
  themeColor,
  withAlpha,
  type DomComponent,
  type Element,
  type StyleColor,
} from '@moonshot-ai/pi-tui/dom';

import { THINKING_PREVIEW_LINES } from '#/tui/constant/rendering';
import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { currentTheme } from '#/tui/theme';
import type { KimiMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';

import { singleLine, span } from '../dialogs/dialog-elements';
import { Markdown } from '../markdown/markdown';
import type { BtwPanelComponent, BtwPanelPhase, BtwTurnView } from './btw-panel';

export const BTW_WIDE_MIN_COLUMNS = 100;
export const BTW_WIDE_MIN_ROWS = 18;
export type BtwFocusTarget = 'main' | 'btw';

const MAIN_MIN_WIDTH = 54;
const BTW_MIN_WIDTH = 38;
const DEFAULT_SPLIT_RATIO = 0.4;
const BTW_UNFOCUSED_OPACITY = 0.6;

const TEXT_SECONDARY = withAlpha(themeColor('text'), 0.76);
const TEXT_MUTED_UI = withAlpha(themeColor('text'), 0.62);
const PLACEHOLDER_COLOR = withAlpha(themeColor('text'), 0.62);
const DECORATIVE_RULE = withAlpha(themeColor('border'), 0.52);

const HOVER_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
const PRESS_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);

const ACCENT_CHIP_BG = withAlpha(themeColor('accent'), 0.16);
const PRIMARY_CHIP_BG = withAlpha(themeColor('primary'), 0.18);
const SUBTLE_CHIP_BG = withAlpha(themeColor('text'), 0.07);
const SUBTLE_CHIP_HOVER_BG = withAlpha(themeColor('text'), 0.14);
const SUBTLE_CHIP_PRESS_BG = withAlpha(themeColor('text'), 0.21);

type InteractiveLook = 'idle' | 'hovered' | 'pressed';

interface InteractivePill {
  readonly element: TextBlock;
  refresh(): void;
}

interface TurnDomEntry {
  readonly root: Box;
  readonly questionRow: Box;
  readonly questionText: TextBlock;
  readonly bodyBox: Box;
  readonly thinkingText: TextBlock;
  readonly waitingText: TextBlock;
  readonly errorText: TextBlock;
  markdown: Markdown | undefined;
  lastPrompt: string;
  lastAnswer: string;
  lastTransient: boolean;
  lastThinking: string;
  lastError: string | undefined;
  lastPhase: BtwPanelPhase | undefined;
}

export interface BtwDomWorkbenchCallbacks {
  readonly onSubmitFollowUp: (prompt: string) => boolean;
  readonly onInterruptOrClose: () => void;
}

export interface BtwWorkbenchDraft {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export function isBtwWideViewport(columns: number, rows: number): boolean {
  return columns >= BTW_WIDE_MIN_COLUMNS && rows >= BTW_WIDE_MIN_ROWS;
}

export function isBtwFocusToggleKey(sequence: string): boolean {
  return (
    sequence === '\x1c' ||
    sequence === '\x1b\\' ||
    matchesKey(sequence, Key.ctrl('\\')) ||
    matchesKey(sequence, Key.alt('\\'))
  );
}

function bindPill(
  element: TextBlock,
  onClick: () => void,
  onPaint: (look: InteractiveLook) => void,
): InteractivePill {
  let look: InteractiveLook = 'idle';
  element.style.cursor = 'pointer';
  const setLook = (next: InteractiveLook): void => {
    if (look === next) return;
    look = next;
    onPaint(look);
  };
  element.addEventListener('pointerenter', () => setLook('hovered'));
  element.addEventListener('pointerleave', () => setLook('idle'));
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 'left') return;
    event.stopPropagation();
    event.preventDefault();
    setLook('pressed');
  });
  element.addEventListener('pointerup', (event) => {
    event.stopPropagation();
    if (look === 'pressed') setLook('hovered');
  });
  element.addEventListener('click', (event) => {
    event.stopPropagation();
    event.preventDefault();
    onClick();
  });
  onPaint(look);
  return { element, refresh: () => onPaint(look) };
}

function createActionPill(
  label: string,
  tone: 'subtle' | 'ghost',
  onClick: () => void,
): InteractivePill {
  const element = singleLine(label, { flexShrink: 0, userSelect: 'none' });
  return bindPill(element, onClick, (look) => {
    const subtleBg: StyleColor =
      look === 'pressed'
        ? SUBTLE_CHIP_PRESS_BG
        : look === 'hovered'
          ? SUBTLE_CHIP_HOVER_BG
          : SUBTLE_CHIP_BG;
    const ghostBg: StyleColor | undefined =
      look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
    element.style.backgroundColor = tone === 'subtle' ? subtleBg : ghostBg;
    element.style.color =
      look === 'pressed'
        ? themeColor('accent')
        : look === 'hovered'
          ? themeColor('textStrong')
          : TEXT_SECONDARY;
    element.style.bold = look !== 'idle';
  });
}

function hasLinkAncestor(target: Element | null, boundary: Element): boolean {
  for (let current = target; current !== null && current !== boundary; current = current.parent) {
    const href = (current as { readonly href?: unknown }).href;
    if (typeof href === 'string' && href.length > 0) return true;
  }
  return false;
}

function tailThinkingLines(thinking: string): string {
  const lines = thinking.split('\n');
  return lines.length > THINKING_PREVIEW_LINES
    ? lines.slice(lines.length - THINKING_PREVIEW_LINES).join('\n')
    : thinking;
}

function createTurnDomEntry(): TurnDomEntry {
  const root = new Box();
  Object.assign(root.style, {
    flexDirection: 'column',
    gap: 1,
    flexShrink: 0,
  });

  const questionRow = new Box();
  Object.assign(questionRow.style, {
    flexDirection: 'row',
    alignItems: 'start',
    flexShrink: 0,
  });
  const marker = singleLine('┃ ❯ ', {
    width: visibleWidth('┃ ❯ '),
    flexShrink: 0,
    color: themeColor('accent'),
    bold: true,
    userSelect: 'none',
  });
  const questionText = new TextBlock('');
  Object.assign(questionText.style, {
    flexGrow: 1,
    flexShrink: 1,
    color: themeColor('textStrong'),
    bold: true,
    userSelect: 'text',
  });
  questionRow.append(marker, questionText);

  const bodyBox = new Box();
  Object.assign(bodyBox.style, {
    flexDirection: 'column',
    gap: 0,
    flexShrink: 0,
  });

  const thinkingText = new TextBlock('');
  Object.assign(thinkingText.style, {
    color: themeColor('textDim'),
    userSelect: 'text',
  });
  thinkingText.hidden = true;

  const waitingText = singleLine('Waiting for answer…', {
    color: TEXT_MUTED_UI,
    userSelect: 'none',
  });
  waitingText.hidden = true;

  const errorText = new TextBlock('');
  Object.assign(errorText.style, {
    color: themeColor('error'),
    userSelect: 'text',
  });
  errorText.hidden = true;

  bodyBox.append(thinkingText, waitingText, errorText);
  root.append(questionRow, bodyBox);

  return {
    root,
    questionRow,
    questionText,
    bodyBox,
    thinkingText,
    waitingText,
    errorText,
    markdown: undefined,
    lastPrompt: '',
    lastAnswer: '',
    lastTransient: false,
    lastThinking: '',
    lastError: undefined,
    lastPhase: undefined,
  };
}

export class BtwDomWorkbench {
  readonly root = new Box();
  readonly narrowTabBar = new Box();
  readonly splitPane = new SplitPane();
  readonly btwHeader = new Box();
  readonly btwScroll = new ScrollView();
  readonly composerFrame = new Box();
  readonly textArea = new TextArea();

  private readonly tabMainPill: InteractivePill;
  private readonly tabBtwPill: InteractivePill;
  private readonly narrowHint: TextBlock;
  private readonly narrowEscPill: InteractivePill;
  private readonly btwTitleLeft: TextBlock;
  private readonly btwSwitchPill: InteractivePill;
  private readonly btwEscPill: InteractivePill;
  private readonly emptyStateText: TextBlock;
  private readonly noticesBox = new Box();
  private readonly composerWrap = new Box();
  private readonly promptEl: TextBlock;
  private readonly badgeEl: TextBlock;
  private readonly footerBox = new Box();
  private readonly hintLine1: TextBlock;
  private readonly hintLine2: TextBlock;
  private readonly spinner: SpinnerTicker;
  private readonly disposeInputListener: () => void;
  private readonly turnEntries: TurnDomEntry[] = [];

  private callbacks: BtwDomWorkbenchCallbacks | undefined;
  private panel: BtwPanelComponent | undefined;
  private mainSlot: AnsiComponentElement | undefined;
  private currentFocusTarget: BtwFocusTarget = 'main';
  private pendingFocusTarget: BtwFocusTarget | undefined;
  private unreadReady = false;
  private wasBtwRunning = false;
  private lastAutoRightSize: number | undefined;
  private lastSyncedPanel: BtwPanelComponent | undefined;
  private lastSyncedRevision = -1;
  private lastSyncedPalette = currentTheme.palette;
  private headerStatusKey = '';
  private narrowStatusKey = '';
  private disposed = false;

  constructor(
    private readonly ui: TuiDomScreen,
    private readonly isMainStreaming: () => boolean,
    private readonly focusMainComponent: () => void,
    private readonly isMainActionPending: () => boolean = () => false,
  ) {
    this.disposeInputListener = this.ui.addInputListener((data) => {
      if (
        this.disposed ||
        this.panel === undefined ||
        !this.root.isConnected ||
        isKeyRelease(data) ||
        isKeyRepeat(data)
      ) {
        return undefined;
      }
      const active = this.ui.document.activeElement;
      if (active !== null && !this.root.contains(active)) {
        return undefined;
      }
      const focused = this.ui.getFocusedComponent();
      if (
        active === null &&
        focused !== null &&
        !this.root.contains(this.ui.elementOf(focused) ?? null)
      ) {
        return undefined;
      }
      if (isBtwFocusToggleKey(normalizeCapsLockedCtrl(data))) {
        this.toggleFocus();
        return { consume: true };
      }
      return undefined;
    });
    this.spinner = new SpinnerTicker(() => {
      if (this.disposed) return;
      this.sync();
      this.ui.requestRender();
    });

    Object.assign(this.root.style, {
      flexDirection: 'column',
      flexGrow: 1,
      flexShrink: 1,
    });

    Object.assign(this.narrowTabBar.style, {
      flexDirection: 'row',
      alignItems: 'center',
      height: 2,
      borderBottomStyle: 'solid',
      borderBottomColor: DECORATIVE_RULE,
      paddingLeft: 1,
      paddingRight: 1,
      gap: 1,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.narrowTabBar.hidden = true;

    const tabMainEl = singleLine(' ● Main Session ', { flexShrink: 0, userSelect: 'none' });
    this.tabMainPill = bindPill(
      tabMainEl,
      () => this.setFocusTarget('main'),
      (look) => {
        const active = this.currentFocusTarget === 'main';
        const actionPending = !active && this.isMainActionPending();
        if (active) {
          tabMainEl.style.backgroundColor = PRIMARY_CHIP_BG;
          tabMainEl.style.color = themeColor('primary');
          tabMainEl.style.bold = true;
        } else {
          tabMainEl.style.backgroundColor =
            look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
          tabMainEl.style.color = actionPending
            ? themeColor('warning')
            : look === 'hovered'
              ? themeColor('textStrong')
              : TEXT_SECONDARY;
          tabMainEl.style.bold = actionPending;
        }
      },
    );

    const tabBtwEl = singleLine(' ✦ BTW (0) ', { flexShrink: 0, userSelect: 'none' });
    this.tabBtwPill = bindPill(
      tabBtwEl,
      () => this.setFocusTarget('btw'),
      (look) => {
        const active = this.currentFocusTarget === 'btw';
        if (active) {
          tabBtwEl.style.backgroundColor = ACCENT_CHIP_BG;
          tabBtwEl.style.color = themeColor('accent');
          tabBtwEl.style.bold = true;
        } else {
          tabBtwEl.style.backgroundColor =
            look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
          const highlighted = this.unreadReady || (this.panel?.isRunning() ?? false);
          tabBtwEl.style.color = highlighted
            ? themeColor('accent')
            : look === 'hovered'
              ? themeColor('textStrong')
              : TEXT_SECONDARY;
          tabBtwEl.style.bold = this.unreadReady;
        }
      },
    );

    const narrowSpacer = singleLine('', { flexGrow: 1, flexShrink: 1, userSelect: 'none' });
    this.narrowHint = singleLine('Ctrl+\\ switch', {
      color: TEXT_MUTED_UI,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.narrowEscPill = createActionPill(' Esc ', 'ghost', () => {
      this.callbacks?.onInterruptOrClose();
    });
    this.narrowTabBar.append(
      tabMainEl,
      tabBtwEl,
      narrowSpacer,
      this.narrowHint,
      this.narrowEscPill.element,
    );

    this.splitPane.sizedPane = 'trailing';
    Object.assign(this.splitPane.style, {
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
      minHeight: 1,
      borderColor: DECORATIVE_RULE,
    });
    Object.assign(this.splitPane.leading.style, {
      flexDirection: 'column',
      minWidth: MAIN_MIN_WIDTH,
    });
    Object.assign(this.splitPane.trailing.style, {
      flexDirection: 'column',
      minWidth: BTW_MIN_WIDTH,
    });
    this.splitPane.trailing.hidden = true;

    Object.assign(this.btwHeader.style, {
      flexDirection: 'row',
      alignItems: 'center',
      height: 2,
      paddingLeft: 2,
      paddingRight: 2,
      borderBottomStyle: 'solid',
      borderBottomColor: DECORATIVE_RULE,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.btwTitleLeft = singleLine('', {
      flexGrow: 1,
      flexShrink: 1,
      userSelect: 'none',
    });
    const titleGap = singleLine(' ', { flexShrink: 0, userSelect: 'none' });
    this.btwSwitchPill = createActionPill(' ⇄ Ctrl+\\ ', 'subtle', () => {
      this.toggleFocus();
    });
    const headerGap = singleLine(' ', { flexShrink: 0, userSelect: 'none' });
    this.btwEscPill = createActionPill(' Esc ', 'ghost', () => {
      this.callbacks?.onInterruptOrClose();
    });
    this.btwHeader.append(
      this.btwTitleLeft,
      titleGap,
      this.btwSwitchPill.element,
      headerGap,
      this.btwEscPill.element,
    );

    this.btwScroll.stickToBottom = true;
    Object.assign(this.btwScroll.style, {
      flexDirection: 'column',
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
      minHeight: 2,
      paddingLeft: 2,
      paddingRight: 2,
      paddingTop: 1,
      paddingBottom: 1,
      gap: 1,
      scrollbarWidth: 'thin',
      overscrollBehavior: 'contain',
      userSelect: 'contain',
    });
    this.emptyStateText = singleLine('Ready for a side question…', {
      color: TEXT_MUTED_UI,
      userSelect: 'none',
    });
    Object.assign(this.noticesBox.style, {
      flexDirection: 'column',
      gap: 0,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.noticesBox.hidden = true;
    this.btwScroll.append(this.emptyStateText, this.noticesBox);

    Object.assign(this.composerWrap.style, {
      flexDirection: 'column',
      paddingLeft: 2,
      paddingRight: 2,
      flexShrink: 0,
      userSelect: 'contain',
    });
    Object.assign(this.composerFrame.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('border'),
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: 'row',
      alignItems: 'start',
      flexShrink: 0,
      cursor: 'text',
    });
    this.promptEl = singleLine('✦ ', {
      width: 2,
      color: themeColor('accent'),
      bold: true,
      flexShrink: 0,
      userSelect: 'none',
    });
    Object.assign(this.textArea.style, {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 6,
      minHeight: 1,
      maxHeight: 4,
      color: themeColor('text'),
      placeholderColor: PLACEHOLDER_COLOR,
      scrollbarWidth: 'thin',
      overscrollBehavior: 'contain',
    });
    this.badgeEl = singleLine(' ✦ Follow-up ', {
      position: 'absolute',
      top: -1,
      left: 1,
      height: 1,
      color: themeColor('accent'),
      bold: true,
      userSelect: 'none',
    });
    this.badgeEl.hidden = true;
    this.composerFrame.append(this.promptEl, this.textArea, this.badgeEl);

    Object.assign(this.footerBox.style, {
      flexDirection: 'column',
      height: 2,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.hintLine1 = singleLine('', {
      height: 1,
      color: TEXT_MUTED_UI,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.hintLine2 = singleLine('', {
      height: 1,
      color: TEXT_MUTED_UI,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.footerBox.append(this.hintLine1, this.hintLine2);
    this.composerWrap.append(this.composerFrame, this.footerBox);

    this.splitPane.trailing.append(this.btwHeader, this.btwScroll, this.composerWrap);
    this.root.append(this.narrowTabBar, this.splitPane);

    this.bindEvents();
  }

  get focusTarget(): BtwFocusTarget {
    return this.currentFocusTarget;
  }

  isOpen(): boolean {
    return this.panel !== undefined;
  }

  setCallbacks(callbacks: BtwDomWorkbenchCallbacks): void {
    this.callbacks = callbacks;
  }

  snapshotDraft(): BtwWorkbenchDraft {
    return {
      value: this.textArea.value,
      selectionStart: this.textArea.selectionStart,
      selectionEnd: this.textArea.selectionEnd,
    };
  }

  restoreDraft(draft: BtwWorkbenchDraft | undefined): void {
    if (draft === undefined) return;
    this.textArea.value = draft.value;
    this.textArea.setSelectionRange(draft.selectionStart, draft.selectionEnd);
  }

  invalidateTheme(): void {
    this.lastSyncedRevision = -1;
    this.sync();
  }

  mountMainStack(mainStack: Component): void {
    if (this.mainSlot?.component === mainStack) return;
    this.mainSlot?.remove();
    const slot = new AnsiComponentElement(mainStack);
    Object.assign(slot.style, {
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 1,
    });
    this.mainSlot = slot;
    this.splitPane.leading.append(slot);
  }

  openPanel(
    panel: BtwPanelComponent,
    initialFocus: BtwFocusTarget,
    options?: { readonly preserveTextArea?: boolean },
  ): void {
    this.panel = panel;
    this.unreadReady = false;
    this.wasBtwRunning = panel.isRunning();
    this.lastSyncedPanel = undefined;
    this.lastSyncedRevision = -1;
    if (options?.preserveTextArea !== true) {
      this.textArea.value = '';
    }
    this.currentFocusTarget = initialFocus;
    this.pendingFocusTarget = initialFocus;
    this.sync();
    this.applyFocusTarget(initialFocus);
    this.btwScroll.scrollToBottom();
    this.ui.requestRender();
  }

  closePanel(): void {
    this.panel = undefined;
    this.unreadReady = false;
    this.wasBtwRunning = false;
    this.lastSyncedPanel = undefined;
    this.lastSyncedRevision = -1;
    this.headerStatusKey = '';
    this.narrowStatusKey = '';
    this.pendingFocusTarget = undefined;
    this.currentFocusTarget = 'main';
    this.spinner.stop();
    this.textArea.value = '';
    this.sync();
    this.focusMainComponent();
    this.ui.requestRender(true);
  }

  toggleFocus(): boolean {
    if (this.panel === undefined) return false;
    this.setFocusTarget(this.currentFocusTarget === 'btw' ? 'main' : 'btw');
    return true;
  }

  setFocusTarget(target: BtwFocusTarget): void {
    if (this.panel === undefined) return;
    this.currentFocusTarget = target;
    if (target === 'btw') {
      this.unreadReady = false;
    }
    this.pendingFocusTarget = target;
    this.sync();
    this.applyFocusTarget(target);
    this.ui.requestRender();
  }

  sync(): void {
    if (this.disposed) return;
    const columns = Math.max(1, this.ui.terminal.columns || 120);
    const rows = Math.max(1, this.ui.terminal.rows || 30);
    const isWide = isBtwWideViewport(columns, rows);
    const defaultRight = Math.round(columns * DEFAULT_SPLIT_RATIO);
    this.splitPane.defaultPaneSize = defaultRight;
    if (
      this.lastAutoRightSize === undefined ||
      this.splitPane.paneSize === undefined ||
      this.splitPane.paneSize === this.lastAutoRightSize
    ) {
      this.splitPane.paneSize = defaultRight;
      this.lastAutoRightSize = defaultRight;
    }

    const panel = this.panel;
    if (panel === undefined) {
      this.spinner.stop();
      if (!this.narrowTabBar.hidden) this.narrowTabBar.hidden = true;
      if (this.splitPane.leading.hidden) this.splitPane.leading.hidden = false;
      if (!this.splitPane.trailing.hidden) this.splitPane.trailing.hidden = true;
      return;
    }

    if (this.root.isConnected && this.pendingFocusTarget === undefined) {
      const active = this.ui.document.activeElement;
      const focused = this.ui.getFocusedComponent();
      if (active !== null && this.splitPane.trailing.contains(active)) {
        this.currentFocusTarget = 'btw';
        this.unreadReady = false;
      } else if (
        (active !== null && this.splitPane.leading.contains(active)) ||
        (active === null &&
          focused !== null &&
          this.splitPane.leading.contains(this.ui.elementOf(focused) ?? null))
      ) {
        this.currentFocusTarget = 'main';
      }
    }

    const btwRunning = panel.isRunning();
    const mainRunning = this.isMainStreaming();
    if (this.wasBtwRunning && !btwRunning) {
      const lastPhase = panel.getTurns().at(-1)?.phase;
      if (lastPhase === 'done' && this.currentFocusTarget === 'main') {
        this.unreadReady = true;
      }
    }
    this.wasBtwRunning = btwRunning;

    if (btwRunning || (!isWide && mainRunning)) {
      this.spinner.start();
    } else {
      this.spinner.stop();
    }

    if (isWide) {
      if (!this.narrowTabBar.hidden) this.narrowTabBar.hidden = true;
      if (this.btwHeader.hidden) this.btwHeader.hidden = false;
      if (this.splitPane.leading.hidden) this.splitPane.leading.hidden = false;
      if (this.splitPane.trailing.hidden) this.splitPane.trailing.hidden = false;
    } else {
      if (this.narrowTabBar.hidden) this.narrowTabBar.hidden = false;
      if (!this.btwHeader.hidden) this.btwHeader.hidden = true;
      const showBtw = this.currentFocusTarget === 'btw';
      if (showBtw) {
        if (this.splitPane.trailing.hidden) this.splitPane.trailing.hidden = false;
        if (!this.splitPane.leading.hidden) this.splitPane.leading.hidden = true;
      } else {
        if (this.splitPane.leading.hidden) this.splitPane.leading.hidden = false;
        if (!this.splitPane.trailing.hidden) this.splitPane.trailing.hidden = true;
      }
      this.syncNarrowTabBar(panel, columns, mainRunning, btwRunning);
    }

    const rightCols = isWide ? (this.splitPane.paneSize ?? defaultRight) : columns;
    this.syncHeader(panel, rightCols, btwRunning);
    this.syncTurns(panel);
    this.syncComposerChrome(isWide, rightCols, rows);

    if (this.pendingFocusTarget !== undefined && this.root.isConnected) {
      const active = this.ui.document.activeElement;
      if (active === null || this.root.contains(active)) {
        const target = this.pendingFocusTarget;
        this.pendingFocusTarget = undefined;
        this.applyFocusTarget(target);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disposeInputListener();
    this.spinner.stop();
  }

  private applyFocusTarget(target: BtwFocusTarget): void {
    const active = this.ui.document.activeElement;
    if (active !== null && !this.root.contains(active)) return;
    if (target === 'btw') {
      if (this.root.isConnected && !this.textArea.isFocused) {
        this.textArea.focus();
      }
      return;
    }
    this.focusMainComponent();
  }

  private syncNarrowTabBar(
    panel: BtwPanelComponent,
    columns: number,
    mainRunning: boolean,
    btwRunning: boolean,
  ): void {
    const count = panel.getTurns().length;
    const spinnerFrame = this.spinner.current;
    const actionPending = this.currentFocusTarget !== 'main' && this.isMainActionPending();
    const key = `${String(columns)}:${String(count)}:${String(actionPending)}:${mainRunning ? spinnerFrame : 'idle'}:${btwRunning ? spinnerFrame : 'idle'}:${String(this.unreadReady)}:${this.currentFocusTarget}`;
    if (key === this.narrowStatusKey) return;
    this.narrowStatusKey = key;

    this.tabMainPill.element.textContent = actionPending
      ? ' ● Main · ! Action '
      : mainRunning
        ? ` ● Main · ${spinnerFrame} `
        : columns >= 68
          ? ' ● Main Session '
          : ' ● Main ';

    let btwSuffix = `(${String(count)})`;
    if (btwRunning) {
      btwSuffix =
        columns >= 68
          ? `(${String(count)}) · ${spinnerFrame} Answering…`
          : `· ${spinnerFrame} Answering…`;
    } else if (this.unreadReady && this.currentFocusTarget === 'main') {
      btwSuffix = `(${String(count)}) · ✓ Ready`;
    }
    this.tabBtwPill.element.textContent = ` ✦ BTW ${btwSuffix} `;

    if (columns >= 74) {
      this.narrowHint.hidden = false;
      this.narrowHint.textContent = 'Ctrl+\\ switch';
    } else if (columns >= 58) {
      this.narrowHint.hidden = false;
      this.narrowHint.textContent = '^\\ switch';
    } else {
      this.narrowHint.hidden = true;
    }

    this.tabMainPill.refresh();
    this.tabBtwPill.refresh();
  }

  private syncHeader(
    panel: BtwPanelComponent,
    availCols: number,
    btwRunning: boolean,
  ): void {
    const turns = panel.getTurns();
    const count = turns.length;
    const lastPhase = turns.at(-1)?.phase;
    const interrupted = lastPhase === 'interrupted';
    const compact = availCols < 52;
    const spinnerFrame = btwRunning ? this.spinner.current : '';
    const key = `${String(count)}:${String(btwRunning)}:${spinnerFrame}:${String(interrupted)}:${String(compact)}`;
    if (key === this.headerStatusKey) return;
    this.headerStatusKey = key;

    const nodes = [
      span('✦ BTW', { color: themeColor('accent'), bold: true, userSelect: 'none' }),
    ];
    if (btwRunning) {
      nodes.push(
        span(` · ${spinnerFrame} Answering…`, {
          color: themeColor('accent'),
          userSelect: 'none',
        }),
      );
    } else if (interrupted) {
      nodes.push(
        span(' · Interrupted', {
          color: themeColor('warning'),
          userSelect: 'none',
        }),
      );
    } else {
      nodes.push(
        span(
          compact
            ? ` (${String(count)}) · Read-only`
            : ` (${String(count)}) · Read-only side chat`,
          { color: TEXT_MUTED_UI, userSelect: 'none' },
        ),
      );
    }
    this.btwTitleLeft.replaceChildren(...nodes);
  }

  private syncTurns(panel: BtwPanelComponent): void {
    const revision = panel.getRevision();
    const palette = currentTheme.palette;
    const paletteChanged = this.lastSyncedPalette !== palette;
    if (
      this.lastSyncedPanel === panel &&
      this.lastSyncedRevision === revision &&
      !paletteChanged
    ) {
      return;
    }
    this.lastSyncedPanel = panel;
    this.lastSyncedRevision = revision;
    this.lastSyncedPalette = palette;

    const turns = panel.getTurns();
    const notices = panel.getTransientNotices();
    const markdownTheme = panel.getMarkdownTheme();

    this.emptyStateText.hidden = turns.length > 0;

    while (this.turnEntries.length > turns.length) {
      const removed = this.turnEntries.pop();
      removed?.root.remove();
    }
    while (this.turnEntries.length < turns.length) {
      const entry = createTurnDomEntry();
      this.turnEntries.push(entry);
      this.btwScroll.insertBefore(entry.root, this.noticesBox);
    }

    for (let i = 0; i < turns.length; i++) {
      this.syncSingleTurn(this.turnEntries[i]!, turns[i]!, markdownTheme, paletteChanged);
    }

    if (notices.length === 0) {
      this.noticesBox.hidden = true;
      if (this.noticesBox.children.length > 0) this.noticesBox.replaceChildren();
    } else {
      this.noticesBox.hidden = false;
      this.noticesBox.replaceChildren(
        ...notices.map((notice) => {
          const line = new TextBlock(notice);
          Object.assign(line.style, {
            color: themeColor('warning'),
            userSelect: 'none',
          });
          return line;
        }),
      );
    }
  }

  private syncSingleTurn(
    entry: TurnDomEntry,
    turn: BtwTurnView,
    baseMarkdownTheme: ReturnType<BtwPanelComponent['getMarkdownTheme']>,
    paletteChanged: boolean,
  ): void {
    const hasPrompt = turn.prompt.length > 0;
    entry.questionRow.hidden = !hasPrompt;
    if (hasPrompt && entry.lastPrompt !== turn.prompt) {
      entry.lastPrompt = turn.prompt;
      entry.questionText.textContent = turn.prompt;
    }

    const answer = turn.answer.trim();
    const thinking = turn.thinking.trim();
    const transient = turn.phase === 'running';

    if (answer.length > 0) {
      const theme: KimiMarkdownTheme = transient
        ? { ...baseMarkdownTheme, transient: true }
        : baseMarkdownTheme;
      if (entry.markdown === undefined) {
        entry.markdown = new Markdown(
          answer,
          0,
          0,
          theme,
          undefined,
          createMarkdownOptions(),
        );
        entry.bodyBox.insertBefore(entry.markdown[DOM_ELEMENT](), entry.thinkingText);
        entry.lastAnswer = answer;
        entry.lastTransient = transient;
      } else {
        if (entry.lastTransient !== transient || paletteChanged) {
          entry.markdown.setTheme(theme);
          entry.lastTransient = transient;
        }
        if (entry.lastAnswer !== answer) {
          entry.markdown.setText(answer);
          entry.lastAnswer = answer;
        }
        entry.markdown[DOM_ELEMENT]().hidden = false;
      }
      entry.thinkingText.hidden = true;
      entry.waitingText.hidden = true;
    } else {
      if (entry.markdown !== undefined) {
        entry.markdown[DOM_ELEMENT]().hidden = true;
      }
      if (thinking.length > 0) {
        const preview = tailThinkingLines(thinking);
        if (entry.lastThinking !== preview) {
          entry.thinkingText.textContent = preview;
          entry.lastThinking = preview;
        }
        entry.thinkingText.hidden = false;
        entry.waitingText.hidden = true;
      } else {
        entry.thinkingText.hidden = true;
        entry.waitingText.hidden = turn.error !== undefined || turn.phase !== 'running';
      }
    }

    if (turn.error !== undefined) {
      if (entry.lastError !== turn.error) {
        entry.errorText.textContent = turn.error;
        entry.lastError = turn.error;
      }
      entry.errorText.style.color =
        turn.phase === 'interrupted' ? themeColor('warning') : themeColor('error');
      entry.errorText.hidden = false;
    } else {
      entry.errorText.hidden = true;
      entry.lastError = undefined;
    }
    entry.lastPhase = turn.phase;
  }

  private syncComposerChrome(isWide: boolean, rightCols: number, rows: number): void {
    const btwFocused = this.panel !== undefined && this.currentFocusTarget === 'btw';
    const compactRows = rows <= 20;

    this.composerFrame.style.borderColor = btwFocused
      ? themeColor('accent')
      : themeColor('border');
    this.composerFrame.style.opacity = btwFocused ? undefined : BTW_UNFOCUSED_OPACITY;
    this.promptEl.style.color = btwFocused ? themeColor('accent') : TEXT_MUTED_UI;
    this.textArea.placeholder = btwFocused
      ? rightCols >= 52
        ? 'Ask a read-only follow-up… (Enter to send)'
        : 'Ask a follow-up… (Enter)'
      : rightCols >= 40
        ? 'Ctrl+\\ or click to follow up…'
        : 'Ctrl+\\ to follow up…';
    this.textArea.style.maxHeight = btwFocused ? (compactRows ? 2 : 4) : 1;
    this.badgeEl.hidden = !btwFocused;

    const hideFooter = compactRows && !isWide;
    this.footerBox.hidden = hideFooter;
    if (!hideFooter) {
      this.footerBox.style.height = isWide ? 2 : 1;
      this.hintLine2.hidden = !isWide;
      if (btwFocused) {
        this.hintLine1.style.color = TEXT_SECONDARY;
        this.hintLine1.textContent =
          rightCols >= 48
            ? ' Read-only · Ctrl+\\ back to Main · Esc close'
            : ' Read-only · Ctrl+\\ Main · Esc';
        this.hintLine2.textContent = isWide ? ' ✦ isolated context · no file writes' : '';
      } else {
        this.hintLine1.style.color = TEXT_MUTED_UI;
        this.hintLine1.textContent =
          rightCols >= 46
            ? ' Read-only side chat · Ctrl+\\ to focus'
            : ' Read-only · Ctrl+\\ focus';
        this.hintLine2.textContent = '';
      }
    }
  }

  private bindEvents(): void {
    this.composerFrame.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left' || this.panel === undefined) return;
      if (event.target !== this.textArea) {
        event.preventDefault();
        this.setFocusTarget('btw');
      }
    });

    this.textArea.addEventListener('focus', () => {
      if (this.panel === undefined) return;
      if (this.currentFocusTarget !== 'btw') {
        this.currentFocusTarget = 'btw';
        this.unreadReady = false;
        this.sync();
      } else {
        const columns = Math.max(1, this.ui.terminal.columns || 120);
        const rows = Math.max(1, this.ui.terminal.rows || 30);
        const isWide = isBtwWideViewport(columns, rows);
        const rightCols = isWide
          ? (this.splitPane.paneSize ?? Math.round(columns * DEFAULT_SPLIT_RATIO))
          : columns;
        this.syncComposerChrome(isWide, rightCols, rows);
      }
    });

    this.textArea.addEventListener('keydown', (event) => {
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        const raw = this.textArea.getExpandedValue();
        if (raw.trim().length === 0) return;
        const accepted = this.callbacks?.onSubmitFollowUp(raw) ?? false;
        if (accepted) {
          this.textArea.value = '';
          this.btwScroll.scrollToBottom();
          this.textArea.focus();
          this.ui.requestRender();
        }
      }
    });

    this.btwScroll.addEventListener('click', (event) => {
      if (
        this.panel === undefined ||
        event.defaultPrevented ||
        this.ui.hasActiveSelection() ||
        hasLinkAncestor(event.target, this.btwScroll)
      ) {
        return;
      }
      if (this.currentFocusTarget !== 'btw') {
        this.setFocusTarget('btw');
      }
    });

    this.splitPane.leading.addEventListener('focusin', () => {
      if (this.panel === undefined || this.currentFocusTarget === 'main') return;
      this.currentFocusTarget = 'main';
      this.sync();
    });

    this.splitPane.leading.addEventListener('click', (event) => {
      if (
        this.panel === undefined ||
        event.defaultPrevented ||
        this.ui.hasActiveSelection() ||
        this.currentFocusTarget === 'main'
      ) {
        return;
      }
      this.setFocusTarget('main');
    });

    this.root.addEventListener(
      'keydown',
      (event) => {
        if (this.panel === undefined) return;
        const seq = event.sequence;
        if (isKeyRelease(seq) || event.repeat || isKeyRepeat(seq)) return;
        const normalized = normalizeCapsLockedCtrl(seq);

        if (isBtwFocusToggleKey(normalized)) {
          event.preventDefault();
          this.toggleFocus();
          return;
        }

        if (!this.textArea.isFocused && this.currentFocusTarget !== 'btw') {
          return;
        }

        if (matchesKey(normalized, Key.ctrl('c'))) {
          if (this.textArea.selectionStart < this.textArea.selectionEnd) {
            return;
          }
          event.preventDefault();
          if (this.textArea.value.length > 0) {
            this.textArea.setRangeText('', 0, this.textArea.value.length, 'start');
            return;
          }
          this.callbacks?.onInterruptOrClose();
          return;
        }

        if (matchesKey(normalized, Key.escape)) {
          if (this.textArea.selectionStart < this.textArea.selectionEnd) {
            return;
          }
          event.preventDefault();
          this.callbacks?.onInterruptOrClose();
        }
      },
      { capture: true },
    );
  }
}

export class DomWorkspaceRoot extends VStack implements DomComponent {
  private readonly mainStack = new VStack();

  constructor(
    fullscreenView: Component,
    dockContainer: Component,
    private readonly workbench: BtwDomWorkbench,
  ) {
    super();
    const topOpts = { basis: 0, grow: 1, shrink: 1, minSize: 1 } as const;
    const dockOpts = { basis: 'auto', grow: 0, shrink: 1, minSize: 1 } as const;
    this.addChild(fullscreenView, topOpts);
    this.addChild(dockContainer, dockOpts);
    this.mainStack.addChild(fullscreenView, topOpts);
    this.mainStack.addChild(dockContainer, dockOpts);
    this.workbench.mountMainStack(this.mainStack);
  }

  [DOM_ELEMENT](): Box {
    return this.workbench.root;
  }
}
