import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { IAgentJournal } from './journal';
import type { RecordDehydrator, WireRecord } from './record';

export { ForkLineError, type ForkLineFailure } from './tree';
import type { WireLine } from './tree';

export interface WireRestoreChains {
  readonly restorable: readonly WireRecord[];
  readonly journal: readonly WireRecord[];
}

export interface WireTaskRestore {
  readonly restorable: readonly WireRecord[];
  readonly journal: readonly WireRecord[];
}

export interface IWireService extends IAgentJournal {
  readonly _serviceBrand: undefined;
  readonly readOnly?: boolean;
  beginClose?(): void;

  seal(): Promise<void>;
  open(): Promise<void>;
  ensureOpened(): Promise<void>;
  appendRecord(record: WireRecord, dehydrate?: RecordDehydrator): void;
  readJournal(): AsyncIterable<WireRecord>;
  readRestoreChains(): WireRestoreChains;
  readRestorableChain(): readonly WireRecord[];
  readJournalChain(): readonly WireRecord[];
  readTaskRestore(): Promise<WireTaskRestore>;
  readHumanChain(): readonly WireLine[];
  readLoopChain(): readonly WireLine[];
  readHumanJournal(): readonly WireLine[];
  lengthSnapshot(): { bytes: number | undefined; pending: boolean };
  confirmedLength(): Promise<number | undefined>;
  flush(): Promise<void>;
  drainPersisted(): Promise<void>;
  lineCount(): number;
  lastContextClearLine(): number | undefined;
  journalPath(): string | undefined;
  externallyModified(): boolean;
}

export const IWireService: ServiceIdentifier<IWireService> =
  createDecorator<IWireService>('wireService');
