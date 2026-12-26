import { decodePrintableKey, Key, matchesKey, PasteBurst } from '@moonshot-ai/pi-tui';

const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';
const LINE_BREAK = `${PASTE_START}\n${PASTE_END}`;

export function editsText(data: string): boolean {
  return (
    data.startsWith(PASTE_START) ||
    matchesKey(data, Key.backspace) ||
    decodePrintableKey(data) !== undefined ||
    !/^[\u0000-\u001F\u007F]/u.test(data)
  );
}

function breaksLine(data: string): boolean {
  return matchesKey(data, Key.enter) || matchesKey(data, Key.shift('enter')) || matchesKey(data, Key.ctrl('j'));
}

export class KeyLog {
  private keys: string[] = [];
  private textOnly = false;
  private readonly burst: PasteBurst | undefined;

  constructor(disablePasteBurst: boolean) {
    this.burst = disablePasteBurst ? undefined : new PasteBurst();
  }

  get mayNeedCommandsOrHistory(): boolean {
    if (this.keys.some((key) => matchesKey(key, Key.up))) return true;
    const text = this.keys.map((key) => {
      if (key.startsWith(PASTE_START)) return key.slice(PASTE_START.length, -PASTE_END.length);
      const typed = decodePrintableKey(key) ?? key;
      return /^[\u0000-\u001F\u007F]/u.test(typed) ? ' ' : typed;
    });
    return /(?:^|\s)\//u.test(text.join(''));
  }

  get isEmpty(): boolean {
    return this.keys.length === 0;
  }

  add(data: string): string {
    const key = this.isPastedEnter(data) ? LINE_BREAK : data;
    this.keys.push(key);
    return key;
  }

  putBack(keys: readonly string[]): void {
    this.keys.unshift(...keys);
  }

  clear(): void {
    this.keys = [];
    this.burst?.reset();
  }

  keepTextOnly(): void {
    this.textOnly = true;
  }

  take(): readonly string[] {
    const { keys } = this;
    this.keys = [];
    if (!this.textOnly) return keys;
    const text = keys.flatMap((key) => (breaksLine(key) ? [LINE_BREAK] : editsText(key) ? [key] : []));
    while (text.at(-1) === LINE_BREAK) text.pop();
    return text;
  }

  private isPastedEnter(data: string): boolean {
    if (this.burst === undefined) return false;
    const now = Date.now();
    if (data !== '\n' && matchesKey(data, Key.enter)) {
      if (!this.burst.shouldInsertNewlineInsteadOfSubmit(now)) return false;
      this.burst.extendWindow(now);
      return true;
    }
    if (data.startsWith(PASTE_START) || matchesKey(data, Key.backspace) || !editsText(data)) this.burst.reset();
    else this.burst.onPlainChar(now);
    return false;
  }
}
