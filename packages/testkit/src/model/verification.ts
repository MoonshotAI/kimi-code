import { AsyncLocalStorage } from 'node:async_hooks';

import type { FakeModel } from '#/model/fake-model';

const key = Symbol.for('@moonshot-ai/testkit/model-checks');
const runtime = globalThis as { [key]?: AsyncLocalStorage<ModelChecks> };

export function currentChecks(): ModelChecks | undefined {
  return runtime[key]?.getStore();
}

export async function checkModels(run: () => Promise<void>, passed: () => boolean = () => true): Promise<void> {
  const storage = runtime[key] ??= new AsyncLocalStorage<ModelChecks>();
  const checks = new ModelChecks();
  try {
    await storage.run(checks, run);
    if (passed()) checks.verify();
  } finally {
    checks.pending.clear();
  }
}

export class ModelChecks {
  readonly pending = new Set<FakeModel>();
  private readonly parent = currentChecks();
  private readonly failures: unknown[] = [];

  checked(model: FakeModel): boolean {
    const pending = this.pending.delete(model);
    return this.parent?.checked(model) || pending;
  }

  beforeClose(model: FakeModel): void {
    if (!this.checked(model)) return;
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
