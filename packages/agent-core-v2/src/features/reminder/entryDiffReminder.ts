import type { ILogService } from '#/_base/log/log';

import { hashReminderText, isCompactionSummaryOrigin, variantInjectionOrigin } from './hashStateFold';
import type { IAgentReminderService } from './reminderService';
import type { ReminderFold, ReminderRegistration } from './types';

export interface EntryDiffState {
  readonly fullHash?: string;
  readonly lastHash?: string;
  readonly entryHashes?: Record<string, string>;
}

export interface EntryDiffDisclosure {
  readonly hash: string;
  readonly full: boolean;
  readonly entryHashes: Record<string, string>;
}

function isEntryDiffDisclosure(value: unknown): value is EntryDiffDisclosure {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['hash'] === 'string' &&
    typeof record['full'] === 'boolean' &&
    typeof record['entryHashes'] === 'object' &&
    record['entryHashes'] !== null
  );
}

export function entryDiffFold(variant: string): ReminderFold<EntryDiffState> {
  return {
    initial: () => ({}),
    reduce: (state, message) => {
      if (isCompactionSummaryOrigin(message)) return {};
      const origin = variantInjectionOrigin(message, variant);
      if (origin === undefined) return state;
      const rawDisclosure: unknown = origin.disclosure;
      if (!isEntryDiffDisclosure(rawDisclosure)) return state;
      return rawDisclosure.full
        ? { fullHash: rawDisclosure.hash, lastHash: rawDisclosure.hash, entryHashes: rawDisclosure.entryHashes }
        : { fullHash: state.fullHash, lastHash: rawDisclosure.hash, entryHashes: rawDisclosure.entryHashes };
    },
  };
}

export function hashEntryBlocks(entries: Iterable<readonly [string, string]>): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const [key, block] of entries) hashes[key] = hashReminderText(block);
  return hashes;
}

export interface EntryDiffLabels {
  readonly addedHeader: string;
  readonly modifiedHeader: string;
  readonly removedHeader: string;
  readonly renderRemoved: (id: string) => string;
  readonly joiner: string;
}

export function renderEntryDiff(
  prevHashes: Record<string, string>,
  currBlocks: Map<string, string>,
  currHashes: Record<string, string>,
  labels: EntryDiffLabels,
): string {
  const prevNames = new Set(Object.keys(prevHashes));
  const currNames = new Set(Object.keys(currHashes));
  const added = [...currNames].filter((name) => !prevNames.has(name));
  const removed = [...prevNames].filter((name) => !currNames.has(name));
  const modified = [...currNames].filter(
    (name) => prevNames.has(name) && prevHashes[name] !== currHashes[name],
  );

  const sections: string[] = [];
  if (added.length > 0) {
    sections.push(labels.addedHeader + added.map((name) => currBlocks.get(name) ?? '').join(labels.joiner));
  }
  if (modified.length > 0) {
    sections.push(
      labels.modifiedHeader + modified.map((name) => currBlocks.get(name) ?? '').join(labels.joiner),
    );
  }
  if (removed.length > 0) {
    sections.push(labels.removedHeader + removed.map(labels.renderRemoved).join('\n'));
  }
  return sections.join('\n\n');
}

export interface DiffStateReminderControl {
  readonly registration: ReminderRegistration;
  readonly markDirty: () => void;
}

export function registerEntryDiffReminder(options: {
  readonly reminder: IAgentReminderService;
  readonly variant: string;
  readonly log: ILogService;
  readonly label: string;
  readonly compute: (state: EntryDiffState, signal?: AbortSignal) => Promise<{
    readonly content: string;
    readonly disclosure: EntryDiffDisclosure;
  } | undefined>;
}): DiffStateReminderControl {
  let dirty = true;
  const registration = options.reminder.registerState<EntryDiffState>(
    options.variant,
    entryDiffFold(options.variant),
    async (state, { signal }) => {
      if (!dirty && state.fullHash !== undefined) return undefined;
      try {
        const result = await options.compute(state, signal);
        dirty = false;
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        options.log.warn(`${options.label} reminder compute failed`, { error });
        dirty = false;
        return undefined;
      }
    },
  );
  return {
    registration,
    markDirty: () => {
      dirty = true;
    },
  };
}
