import { PassThrough } from 'node:stream';

import { onTestFinished, vi } from 'vitest';

import { VirtualTerminal } from '../../../../packages/pi-tui/test/virtual-terminal';

export interface FakeStdio {
  readonly output: () => string;
  readonly isRaw: () => boolean;
  type(data: string | Buffer): Promise<void>;
  rows(): Promise<string[]>;
  resize(columns: number, rows: number): void;
}

export async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

export function useFakeStdio(columns = 100, rows = 30): FakeStdio {
  const screen = new VirtualTerminal(columns, rows);
  let raw = false;
  let output = '';
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(mode: boolean) {
      raw = mode;
      return stdin;
    },
  });
  Object.defineProperty(stdin, 'isRaw', { get: () => raw });
  const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: stdin });
  const size = { columns, rows };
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
    stdin.destroy();
  });
  return {
    output: () => output,
    isRaw: () => raw,
    async type(data) {
      stdin.write(data);
      await settle();
    },
    async rows() {
      await vi.waitFor(async () => {
        await screen.flush();
      });
      return screen.getViewport().map((line) => line.trimEnd());
    },
    resize(nextColumns, nextRows) {
      Object.assign(size, { columns: nextColumns, rows: nextRows });
      screen.resize(nextColumns, nextRows);
      process.stdout.emit('resize');
    },
  };
}
