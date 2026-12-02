import type { SessionLockHolder } from '#/persistence/interface/sessionLock';
import { SessionLockHolds } from '#/persistence/interface/sessionLock';

export class InMemorySessionLockService extends SessionLockHolds {
  inspect(): SessionLockHolder | undefined {
    return undefined;
  }

  protected publish(): string {
    return '';
  }

  protected unpublish(): void {}

  protected evict(): void {}
}
