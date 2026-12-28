import {
  Editor,
  isKeyRelease,
  Key,
  matchesKey,
  TuiAltScreen,
  VStack,
  type Component,
  type TUI,
} from '@moonshot-ai/pi-tui';

import {
  injectPromptSymbol,
  PROMPT_PADDING_X,
  wrapWithSideBorders,
} from '#/tui/components/editor/prompt-frame';
import { CTRL_C_HINT, CTRL_D_HINT, EXIT_CONFIRM_WINDOW_MS } from '#/tui/constant/exit-confirm';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { OSC11_QUERY } from '#/tui/constant/terminal';
import { t } from '#/tui/i18n';
import { getBuiltInPalette, type ResolvedTheme } from '#/tui/theme/colors';
import { parseOsc11BackgroundTheme } from '#/tui/theme/terminal-background';
import { currentTheme } from '#/tui/theme/theme';
import { disableFlowControl, type RestoreFlowControl } from '#/utils/flow-control';

import { EarlyTerminal } from './early-terminal';
import { editsText, KeyLog } from './key-log';
import { QuietGate } from './quiet-gate';

export const EARLY_FOOTER_ROWS = 2;

const ESCAPE_SEQUENCE = /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-9;:?<>=]*[ -/]*[@-~]|[@-Z\\^_=>78])/gu;

const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

const EXIT_KEYS = { 'ctrl-c': '\u0003', 'ctrl-d': '\u0004' } as const;

type ExitKind = keyof typeof EXIT_KEYS;

function exitKindOf(data: string): ExitKind | undefined {
  if (matchesKey(data, Key.ctrl('c'))) return 'ctrl-c';
  return matchesKey(data, Key.ctrl('d')) ? 'ctrl-d' : undefined;
}

export interface EarlyInputOptions {
  readonly detectTheme: boolean;
  readonly disablePasteBurst: boolean;
}

export interface ReplayOptions {
  readonly canSubmit: () => boolean;
  readonly disablePasteBurst: boolean;
}

export interface ReplayTarget {
  typeKey(data: string): void;
  setDisablePasteBurst(disabled: boolean): void;
}

class EarlyEditor extends Editor {
  constructor(tui: TUI) {
    const paint = (text: string): string => text;
    super(
      tui,
      {
        borderColor: paint,
        selectList: { selectedPrefix: paint, selectedText: paint, description: paint, scrollInfo: paint, noMatch: paint },
      },
      { paddingX: PROMPT_PADDING_X },
    );
  }

  override render(width: number): string[] {
    const lead = ' '.repeat(CHROME_GUTTER);
    const lines = super.render(Math.max(1, width - CHROME_GUTTER * 2));
    const first = lines[1];
    if (first !== undefined) lines[1] = injectPromptSymbol(first) ?? first;
    return wrapWithSideBorders(lines, (text) => currentTheme.fg('border', text)).map((line) => `${lead}${line}`);
  }
}

export class EarlyInput {
  readonly terminal = new EarlyTerminal();
  readonly background: Promise<ResolvedTheme | null>;
  readonly backgroundAskedAt = performance.now();

  private readonly ui: TuiAltScreen;
  private readonly editor: EarlyEditor;
  private readonly log: KeyLog;
  private readonly restoreFlowControl: RestoreFlowControl | undefined;
  private readonly cleanups: (() => void)[] = [];
  private state: 'shown' | 'taken' | 'withdrawn' = 'shown';
  private holding = true;
  private pressed = false;
  private drawn = true;
  private echoing = true;
  private gate: QuietGate | undefined;
  private flowControlClaimed = false;
  private pendingExit: ExitKind | undefined;
  private stopProgram: (() => void) | undefined;
  private pendingExitTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: EarlyInputOptions) {
    this.log = new KeyLog(options.disablePasteBurst);
    this.restoreFlowControl = disableFlowControl();
    this.ui = new TuiAltScreen(this.terminal);
    this.editor = new EarlyEditor(this.ui);
    this.terminal.onKey = (data) => this.receiveKey(data);
    const root = new VStack();
    const filler: Component = { render: () => [], invalidate: () => {} };
    const footer: Component = {
      render: () => Array.from({ length: EARLY_FOOTER_ROWS }, (_, row) => (row === 0 ? this.hint() : '')),
      invalidate: () => {},
    };
    root.addChild(filler, { basis: 0, grow: 1, shrink: 1, minSize: 0 });
    root.addChild(this.editor, { shrink: 1, minSize: 3 });
    root.addChild(footer, { shrink: 0, minSize: EARLY_FOOTER_ROWS });
    this.ui.setLayoutRoot(root);
    this.ui.setFocus(this.editor);
    this.ui.setSuspendSignalHandler(() => {});
    this.watchProcess();
    this.ui.start();
    this.background = options.detectTheme ? this.queryBackground() : Promise.resolve(null);
    this.ui.renderNow();
  }

  get isShown(): boolean {
    return this.state === 'shown';
  }

  claimFlowControl(): RestoreFlowControl | undefined {
    this.flowControlClaimed = true;
    return this.restoreFlowControl;
  }

  get mayNeedCommandsOrHistory(): boolean {
    return this.log.mayNeedCommandsOrHistory;
  }

  stopWith(stopProgram: () => void): void {
    this.stopProgram = stopProgram;
  }

  handOver(onKeyboardProtocol: (kittyActive: boolean) => void): void {
    this.terminal.onKeyboardProtocol = onKeyboardProtocol;
    if (this.state !== 'shown') return;
    this.state = 'taken';
    this.terminal.acceptsMouse = false;
    this.unwatchProcess();
    onKeyboardProtocol(this.terminal.kittyProtocolActive);
    this.terminal.handOver(() => {
      this.ui.stop();
    });
  }

  withdraw(): void {
    if (this.state !== 'shown') return;
    this.state = 'withdrawn';
    this.unwatchProcess();
    this.clearPendingExit();
    this.log.keepTextOnly();
    this.ui.stop();
  }

  async drawWaitingKeys(): Promise<void> {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    if (this.state !== 'shown' || this.drawn) return;
    this.drawn = true;
    this.ui.renderNow();
  }

  async takeWaitingKeys(): Promise<boolean> {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    return this.pressed || this.terminal.hasUnfinishedKey;
  }

  letPromptAnswer(): void {
    this.log.keepTextOnly();
    this.clearPendingExit();
    this.gate?.dispose();
    if (!this.pressed && !this.terminal.hasUnfinishedKey) {
      this.stopHolding();
      return;
    }
    this.gate = new QuietGate(() => {
      this.stopHolding();
    });
  }

  holdAgain(): void {
    this.gate?.dispose();
    this.gate = undefined;
    this.terminal.acceptsMouse = false;
    this.holding = true;
  }

  replay(target: ReplayTarget, options: ReplayOptions): void {
    this.gate?.dispose();
    this.gate = undefined;
    if (options.canSubmit() && this.typeInto(target, options, options.canSubmit)) {
      if (this.pendingExit !== undefined) target.typeKey(EXIT_KEYS[this.pendingExit]);
      this.clearPendingExit();
      this.stopHolding();
      return;
    }
    this.log.keepTextOnly();
    this.clearPendingExit();
    this.gate = new QuietGate(() => {
      this.typeInto(target, options, () => true);
      this.stopHolding();
    });
  }

  private typeInto(target: ReplayTarget, options: ReplayOptions, mayGoOn: () => boolean): boolean {
    const keys = this.log.take();
    target.setDisablePasteBurst(true);
    try {
      for (const [index, key] of keys.entries()) {
        if (!mayGoOn()) {
          this.log.putBack(keys.slice(index));
          return false;
        }
        target.typeKey(key);
      }
    } finally {
      target.setDisablePasteBurst(options.disablePasteBurst);
    }
    return true;
  }

  private stopHolding(): void {
    this.holding = false;
    this.terminal.acceptsMouse = true;
  }

  private receiveKey(data: string): boolean {
    if (!this.holding) return false;
    if (isKeyRelease(data)) return true;
    this.pressed = true;
    const exitKind = exitKindOf(data);
    if (this.state === 'taken' && this.gate === undefined && exitKind !== undefined) {
      if (this.pendingExit === exitKind) this.terminal.deliver(data);
      this.clearPendingExit();
      if (exitKind === 'ctrl-c') this.log.clear();
      if (this.log.isEmpty) return false;
    }
    this.drawn = false;
    this.gate?.touch();
    if (this.state === 'shown' && exitKind !== undefined && this.handleExitKey(exitKind)) return true;
    this.clearPendingExit();
    const key = this.log.add(data);
    if (this.state !== 'shown' || !this.echoing) return true;
    if (editsText(key)) {
      this.terminal.deliver(key);
    } else {
      this.echoing = false;
      this.ui.requestRender();
    }
    return true;
  }

  private handleExitKey(kind: ExitKind): boolean {
    if (kind === 'ctrl-d' && (!this.echoing || this.editor.getText().length > 0)) return false;
    if (this.pendingExit === kind) {
      this.exit();
      return true;
    }
    this.clearPendingExit();
    this.log.clear();
    this.editor.setText('');
    this.echoing = true;
    this.pendingExit = kind;
    this.pendingExitTimer = setTimeout(() => {
      this.clearPendingExit();
      if (this.state === 'shown') this.ui.requestRender();
    }, EXIT_CONFIRM_WINDOW_MS);
    this.ui.requestRender();
    return true;
  }

  private exit(): void {
    this.clearPendingExit();
    if (this.stopProgram !== undefined) {
      this.stopProgram();
      return;
    }
    this.withdraw();
    process.stdout.write(`${' '.repeat(CHROME_GUTTER)}${t({ en: 'Bye!', zh: '再见！' })}\n`);
    process.exit(0);
  }

  private clearPendingExit(): void {
    clearTimeout(this.pendingExitTimer);
    this.pendingExit = undefined;
  }

  private hint(): string {
    const text =
      this.pendingExit === undefined
        ? this.echoing
          ? ''
          : t({ en: 'Preparing Kimi Code…', zh: '正在启动 Kimi Code…' })
        : this.pendingExit === 'ctrl-c'
          ? t(CTRL_C_HINT)
          : t(CTRL_D_HINT);
    return text === '' ? '' : `${' '.repeat(CHROME_GUTTER)}${currentTheme.fg('textMuted', text)}`;
  }

  private queryBackground(): Promise<ResolvedTheme | null> {
    return new Promise((resolve) => {
      this.terminal.onReport = (data) => {
        const theme = parseOsc11BackgroundTheme(data);
        if (theme === null) return;
        this.terminal.onReport = undefined;
        if (this.state === 'shown') {
          currentTheme.setPalette(getBuiltInPalette(theme));
          this.ui.requestRender(true);
        }
        resolve(theme);
      };
      this.terminal.write(OSC11_QUERY);
    });
  }

  private watchProcess(): void {
    const withdraw = (): void => {
      this.withdraw();
    };
    process.on('uncaughtExceptionMonitor', withdraw);
    this.cleanups.push(() => process.off('uncaughtExceptionMonitor', withdraw));
    for (const [signal, exitCode] of Object.entries(SIGNAL_EXIT_CODES)) {
      const exit = (): void => {
        if (this.state !== 'shown') return;
        this.withdraw();
        process.exit(exitCode);
      };
      process.on(signal, exit);
      this.cleanups.push(() => process.off(signal, exit));
    }
    for (const stream of [process.stdout, process.stderr]) {
      const own = Object.getOwnPropertyDescriptor(stream, 'write');
      const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
      const watched = (...args: unknown[]): boolean => {
        const chunk = args[0] as string | Uint8Array;
        const shows =
          !this.terminal.isWriting &&
          (typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')).replaceAll(ESCAPE_SEQUENCE, '') !== '';
        if (shows) this.withdraw();
        return write(...args);
      };
      Object.defineProperty(stream, 'write', { configurable: true, writable: true, value: watched });
      this.cleanups.push(() => {
        if (own === undefined) Reflect.deleteProperty(stream, 'write');
        else Object.defineProperty(stream, 'write', own);
      });
    }
    const { restoreFlowControl } = this;
    if (restoreFlowControl === undefined) return;
    process.once('exit', () => {
      if (!this.flowControlClaimed) restoreFlowControl();
    });
  }

  private unwatchProcess(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }
}
