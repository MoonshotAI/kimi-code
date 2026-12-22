import type { StorageAppendOptions, StorageRevision, StorageWriteOptions } from './storage';

export class TrackedRewrite implements StorageWriteOptions {
  readonly atomic = true;
  after?: StorageRevision;
}

export class TrackedAppend implements StorageAppendOptions {
  readonly durable = true;
  before?: StorageRevision;
  after?: StorageRevision;

  continuedFrom(expected: StorageRevision | undefined): boolean {
    if (expected === undefined || this.before === undefined) return false;
    if (expected.size === 0 && expected.revision === undefined) return this.before.size === 0;
    return sameRevision(expected, this.before);
  }
}

export function sameRevision(expected: StorageRevision | undefined, actual: StorageRevision | undefined): boolean {
  return expected?.revision !== undefined && expected.revision === actual?.revision && expected.size === actual.size;
}
