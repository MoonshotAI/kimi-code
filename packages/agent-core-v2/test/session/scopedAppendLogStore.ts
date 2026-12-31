import type { IDisposable } from '#/_base/di/lifecycle';
import { Event } from '#/_base/event';
import type { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import type { WireRecord } from '#/wire/record';

export class ScopedAppendLogStore implements IAppendLogStore {
  declare readonly _serviceBrand: undefined;
  readonly appended: WireRecord[] = [];
  private readonly logs = new Map<string, WireRecord[]>();
  readonly onDidWrite: IAppendLogStore['onDidWrite'] = Event.None as IAppendLogStore['onDidWrite'];

  recordsFor(scope: string, key: string): WireRecord[] {
    return structuredClone(this.logs.get(`${scope}\0${key}`) ?? []);
  }

  append<R>(scope: string, key: string, record: R): void {
    const id = `${scope}\0${key}`;
    const records = this.logs.get(id) ?? [];
    const copy = structuredClone(record) as WireRecord;
    this.appended.push(record as WireRecord);
    records.push(copy);
    this.logs.set(id, records);
  }

  async *read<R>(scope: string, key: string): AsyncIterable<R> {
    for (const record of this.logs.get(`${scope}\0${key}`) ?? []) {
      yield structuredClone(record) as R;
    }
  }

  seed(scope: string, key: string, records: readonly WireRecord[]): void {
    this.logs.set(`${scope}\0${key}`, structuredClone([...records]));
  }

  rewrite<R>(scope: string, key: string, records: readonly R[]): Promise<void> {
    this.seed(scope, key, records as readonly WireRecord[]);
    return Promise.resolve();
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }

  flushLog(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  acquire(): IDisposable {
    return { dispose: () => {} };
  }

  drainRetirements(): Promise<void> {
    return Promise.resolve();
  }

  externallyModified(): boolean {
    return false;
  }

  unflushedCount(): number {
    return 0;
  }

  bindWriteGuard(): IDisposable {
    return { dispose: () => undefined };
  }

  holdFlush(): IDisposable {
    return { dispose: () => undefined };
  }
}
