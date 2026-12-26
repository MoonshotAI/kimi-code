import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

import { expect, onTestFinished, vi } from 'vitest';

import { VirtualTerminal } from '../../../../packages/pi-tui/test/virtual-terminal';

export interface FakeStdio {
  readonly output: () => string;
  readonly isRaw: () => boolean;
  type(data: string | Buffer): void;
  rows(): Promise<string[]>;
  rowsShowing(text: string): Promise<string[]>;
  resize(columns: number, rows: number): void;
}

export function useFakeStdio(columns = 100, height = 30): FakeStdio {
  const screen = new VirtualTerminal(columns, height);
  let raw = false;
  let output = '';
  const decoder = new StringDecoder('utf8');
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true,
    setRawMode(mode: boolean) {
      raw = mode;
      return stdin;
    },
    setEncoding: () => stdin,
    resume: () => stdin,
    pause: () => stdin,
  });
  Object.defineProperty(stdin, 'isRaw', { get: () => raw });
  const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: stdin });
  const size = { columns, rows: height };
  const originals = (['isTTY', 'columns', 'rows'] as const).map(
    (key) => [key, Object.getOwnPropertyDescriptor(process.stdout, key)] as const,
  );
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'columns', { configurable: true, get: () => size.columns });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, get: () => size.rows });
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    output += text;
    screen.write(text);
    return true;
  });
  onTestFinished(() => {
    write.mockRestore();
    Object.defineProperty(process, 'stdin', originalStdin);
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) Reflect.deleteProperty(process.stdout, key);
      else Object.defineProperty(process.stdout, key, descriptor);
    }
  });
  const rows = async (): Promise<string[]> => {
    await screen.flush();
    return screen.getViewport().map((line) => line.trimEnd());
  };
  return {
    output: () => output,
    isRaw: () => raw,
    type(data) {
      const text = decoder.write(Buffer.from(data));
      if (text !== '') stdin.emit('data', text);
    },
    rows,
    async rowsShowing(text) {
      return vi.waitFor(async () => {
        const shown = await rows();
        expect(shown.join('\n')).toContain(text);
        return shown;
      });
    },
    resize(nextColumns, nextRows) {
      Object.assign(size, { columns: nextColumns, rows: nextRows });
      screen.resize(nextColumns, nextRows);
      process.stdout.emit('resize');
    },
  };
}
