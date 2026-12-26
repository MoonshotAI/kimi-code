import { ProcessTerminal } from '@moonshot-ai/pi-tui';

import { TERMINAL_FOCUS_IN, TERMINAL_FOCUS_OUT } from '#/tui/constant/terminal';

const MOUSE_REPORT = /^\u001B\[[<M]/u;
const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';
const UNFINISHED_KEY = /\u001B(?:O|\[[0-9:;<]*)?$/u;
const LONGEST_KEY = 32;
const TERMINAL_REPORT = /^\u001B(?:[\]P_^].|\[\?|\[[IO]$|\[[0-9;]*[Rtcn]$)/u;

export class EarlyTerminal extends ProcessTerminal {
  acceptsMouse = true;
  onKey: ((data: string) => boolean) | undefined;
  onReport: ((data: string) => void) | undefined;
  onKeyboardProtocol: ((kittyActive: boolean) => void) | undefined;

  private lastInput = '';
  private pasteArriving = false;
  private focusLost = false;
  private deliverTo: ((data: string) => void) | undefined;
  private resized: (() => void) | undefined;
  private running = false;
  private handingOver = false;
  private writing = false;

  get hasUnfinishedKey(): boolean {
    return this.pasteArriving || UNFINISHED_KEY.test(this.lastInput);
  }

  get isWriting(): boolean {
    return this.writing;
  }

  override start(onInput: (data: string) => void, onResize: () => void): void {
    this.deliverTo = onInput;
    this.resized = onResize;
    if (this.running) return;
    this.running = true;
    process.stdin.on('data', this.noteInput);
    super.start(
      (data) => {
        this.receive(data);
      },
      () => {
        this.resized?.();
      },
    );
  }

  override stop(): void {
    if (this.handingOver) return;
    this.running = false;
    process.stdin.off('data', this.noteInput);
    super.stop();
  }

  override write(data: string): void {
    if (this.handingOver) return;
    this.writing = true;
    try {
      super.write(data);
    } finally {
      this.writing = false;
    }
  }

  override showCursor(): void {
    if (!this.handingOver) super.showCursor();
  }

  handOver(release: () => void): void {
    this.handingOver = true;
    try {
      release();
    } finally {
      this.handingOver = false;
    }
  }

  deliver(data: string): void {
    this.deliverTo?.(data);
  }

  repeatFocusLoss(): void {
    if (this.focusLost) this.deliver(TERMINAL_FOCUS_OUT);
  }

  private readonly noteInput = (data: string | Buffer): void => {
    const text = data.toString();
    const joined = this.lastInput.slice(-LONGEST_KEY) + text;
    const started = joined.lastIndexOf(PASTE_START);
    const ended = joined.lastIndexOf(PASTE_END);
    if (started !== ended) this.pasteArriving = started > ended;
    this.lastInput = joined;
  };

  private receive(data: string): void {
    this.onKeyboardProtocol?.(this.kittyProtocolActive);
    if (MOUSE_REPORT.test(data)) {
      if (this.acceptsMouse) this.deliver(data);
      return;
    }
    if (TERMINAL_REPORT.test(data)) {
      if (data === TERMINAL_FOCUS_IN || data === TERMINAL_FOCUS_OUT) this.focusLost = data === TERMINAL_FOCUS_OUT;
      this.onReport?.(data);
      this.deliver(data);
      return;
    }
    if (this.onKey?.(data) !== true) this.deliver(data);
  }
}
