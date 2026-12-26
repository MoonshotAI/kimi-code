import { AsyncLocalStorage } from 'node:async_hooks';

import type { FakeModel } from '#/model/fake-model';

export const modelChecks = new AsyncLocalStorage<ModelChecks>();

export class ModelChecks {
  readonly pending = new Set<FakeModel>();
  private readonly failures: unknown[] = [];

  beforeClose(model: FakeModel): void {
    if (!this.pending.delete(model)) return;
    try {
      model.verify();
    } catch (error) {
      this.failures.push(error);
    }
  }

  verify(): void {
    for (const model of this.pending) this.beforeClose(model);
    if (this.failures.length === 1) throw this.failures[0];
    if (this.failures.length > 1) throw new AggregateError(this.failures, this.failures.map(String).join('\n'));
  }
}
