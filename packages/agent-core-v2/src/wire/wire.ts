import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { IAgentJournal } from './journal';
import type { ReplaySource } from './replaySource';
import type { WireSpanView } from './wireSpans';
import type { RecordDehydrator, WireRecord } from './record';

export { ForkLineError, type ForkLineFailure } from './tree';
import type { WireLine } from './tree';

export interface WireRestoreChains {
  readonly restorable: readonly WireRecord[];
  readonly journal: readonly WireRecord[];
}

export interface WireTaskRestore {
  readonly delivered: ReadonlySet<string>;
  readonly restorable: readonly WireRecord[];
  readonly journal: readonly WireRecord[];
}

export interface IWireService extends IAgentJournal, ReplaySource {
  readonly _serviceBrand: undefined;
  readonly readOnly?: boolean;
  readonly retiredThrough?: number;
  beginClose?(): void;
  spanView?(): WireSpanView | undefined;
  bindRetirementGuard?(guard: () => boolean): { dispose(): void };
  confirmPublished?(published: { view: WireSpanView; throughSeq: number }, runtimeReadyThrough?: number): number;
  needsReplayForAppend?(record: WireRecord): boolean;

  seal(): Promise<void>;
  open(): Promise<void>;
  ensureOpened(): Promise<void>;
  appendRecord(record: WireRecord, dehydrate?: RecordDehydrator): void;
  readJournal(): AsyncIterable<WireRecord>;
  readRestoreChains(): WireRestoreChains;
  readRestorableChain(): readonly WireRecord[];
  readJournalChain(types?: ReadonlySet<string>): readonly WireRecord[];
  readTaskRestore(): Promise<WireTaskRestore>;
  readHumanChain(): readonly WireLine[];
  readLoopChain(): readonly WireLine[];
  readHumanJournal(): readonly WireLine[];
  flush(): Promise<void>;
  drainPersisted(): Promise<void>;
  lineCount(): number;
  lastContextClearLine(): number | undefined;
  journalPath(): string | undefined;
  externallyModified(): boolean;
}

export const IWireService: ServiceIdentifier<IWireService> =
  createDecorator<IWireService>('wireService');
