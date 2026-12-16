import { SyncDescriptor } from '#/_base/di/descriptors';
import type { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';

import { stubLog } from '../_base/log/stubs';

export function registerAppendLogStore(ix: TestInstantiationService): void {
  if (!ix.get(ILogService)) ix.set(ILogService, stubLog());
  ix.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
}
