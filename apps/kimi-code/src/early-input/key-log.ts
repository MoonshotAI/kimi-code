import { isKeyRelease, Key, matchesKey } from '@moonshot-ai/pi-tui';

const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';
const LINE_BREAK = `${PASTE_START}\n${PASTE_END}`;

export function editsText(data: string): boolean {
  return data.startsWith(PASTE_START) || matchesKey(data, Key.backspace) || !/^[\u0000-\u001F\u007F]/u.test(data);
}

export class KeyLog {
  private keys: string[] = [];
  private textOnly = false;

  get isEmpty(): boolean {
    return this.keys.length === 0;
  }

  add(data: string): void {
    if (!isKeyRelease(data)) this.keys.push(data);
  }

  clear(): void {
    this.keys = [];
  }

  keepTextOnly(): void {
    this.textOnly = true;
  }

  take(): readonly string[] {
    const { keys } = this;
    this.keys = [];
    if (!this.textOnly) return keys;
    const text = keys.flatMap((key) => (matchesKey(key, Key.enter) ? [LINE_BREAK] : editsText(key) ? [key] : []));
    while (text.at(-1) === LINE_BREAK) text.pop();
    return text;
  }
}
