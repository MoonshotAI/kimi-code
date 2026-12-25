import { ProcessTerminal } from '@moonshot-ai/pi-tui';

const MOUSE_REPORT = /^\u001B\[[<M]/u;
const TERMINAL_REPORT = /^\u001B(?:[\]P_^].|\[\?|\[[IO]$|\[[0-9;]*[Rtcn]$)/u;

export class EarlyTerminal extends ProcessTerminal {
  acceptsMouse = true;
  onKey: ((data: string) => boolean) | undefined;
  onReport: ((data: string) => void) | undefined;
  onKeyboardProtocol: ((kittyActive: boolean) => void) | undefined;

  private lastInput = '';
  private deliverTo: ((data: string) => void) | undefined;
  private resized: (() => void) | undefined;
  private running = false;
  private handingOver = false;
  private writing = false;

  get hasUnfinishedKey(): boolean {
    return this.lastInput.endsWith('\u001B');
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

  private readonly noteInput = (data: string | Buffer): void => {
    this.lastInput = data.toString();
  };

  private receive(data: string): void {
    this.onKeyboardProtocol?.(this.kittyProtocolActive);
    if (MOUSE_REPORT.test(data)) {
      if (this.acceptsMouse) this.deliver(data);
      return;
    }
    if (TERMINAL_REPORT.test(data)) {
      this.onReport?.(data);
      this.deliver(data);
      return;
    }
    if (this.onKey?.(data) !== true) this.deliver(data);
  }
}
