import { current, freeze, Immer, isDraft, isDraftable, nothing, produce, type Objectish } from 'immer';

import { BugIndicatingError } from '#/_base/errors/errors';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ILogService } from '#/_base/log/log';
import { Service } from '#/_base/di/service';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { type CollectionView } from '#/_base/di/collection';
import { AgentSpaceImpl, type AgentSpaceHost } from '#/agent/agentContext/agentSpace';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { withLegacyUndoCheckpoints } from '#/agent/undo/turnUndo';
import {
  event2FromRecord,
  type AgentDomainTrait,
  type Event2,
  type Event2Class,
} from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { useReplayView } from '#/wire/replaySource';
import { IWireService, type WireRestoreChains } from '#/wire/wire';
import { WireError, WireErrors } from '#/wire/errors';
import { ContextAppendMessage } from '#/agent/contextMemory/contextEvents';
import { isHumanRecordType } from '#/wire/human';
import { AGENT_SWITCHED_TYPE } from '#/wire/tree/index';
import type { WireRecord } from '#/wire/record';

import {
  AgentModelContribution,
  agentModelDefinitions,
  type AgentModel,
  type AgentModelDefinition,
} from './agentModel';
import {
  IEventDispatcher,
  type DurableAgentRuntimeParticipant,
  type ReplayOutcome,
  type RestorePhase,
} from './eventDispatcher';
import { StateError, StateErrors } from './errors';
import {
  type StateFold,
  type FoldContext,
  type ReplayableStateKey,
} from './state';
import {
  EventStateContribution,
  collectEventClasses,
  type EventStateContributionRecord,
} from './stateContribution';

const MAX_DRAIN = 100;
const DISPATCH_STUCK_WARN_MS = 30_000;

const replayImmer = new Immer({ autoFreeze: false });

const UNREPORTED_WIRE_RECORD_TYPES: ReadonlySet<string> = new Set([
  'staleGuard.recorded',
  'staleGuard.cleared',
  AGENT_SWITCHED_TYPE,
  'context.undone',
]);

export class CycleError extends StateError {
  constructor(readonly depth: number, readonly eventTypes: readonly string[]) {
    super(
      StateErrors.codes.STATE_CYCLE,
      `Event dispatch cascade exceeded MAX_DRAIN (${depth}); possible event cycle`,
      { details: { depth, eventTypes: eventTypes.slice(0, 20) } },
    );
    this.name = 'CycleError';
  }
}

interface StateMeta {
  checkpoints: unknown[];
}

interface QueuedEvent {
  readonly event: Event2<any>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

type AttachmentApplier = (
  state: any,
  event: Event2<any>,
  ctx: FoldContextImpl,
) => unknown;

interface Attachment {
  readonly id: string;
  readonly appliers: ReadonlyMap<Event2Class<any, any>, AttachmentApplier>;
  readonly meta: StateMeta;
  readonly undoable: boolean;
  readonly initial: unknown;
  readonly getState: () => any;
  readonly commit: (state: any) => void;
  readonly key?: ReplayableStateKey<any>;
  readonly participant?: DurableAgentRuntimeParticipant;
}

interface PreparedAttachment {
  readonly attachment: Attachment;
  readonly next: unknown;
}

interface ResolvedRecord {
  readonly cls: Event2Class<any, any> | undefined;
  readonly event: Event2<any> | undefined;
}

class FoldContextImpl implements FoldContext {
  pendingCheckpoint = false;
  checkpointSnapshot: unknown;
  pendingClear = false;
  pendingUndo: number | undefined;

  constructor(
    private readonly owner: EventDispatcherService,
    readonly silent: boolean,
    private readonly readCurrent: () => unknown,
  ) {}

  checkpoint(): void {
    if (!this.silent) return;
    this.pendingCheckpoint = true;
    this.checkpointSnapshot = this.readCurrent();
  }

  clearCheckpoints(): void {
    if (!this.silent) return;
    this.pendingClear = true;
  }

  undoToCheckpoint(count: number): void {
    if (!this.silent) return;
    this.pendingUndo = count;
  }

  emit(event: Event2<any>): void {
    if (this.silent) return;
    this.owner.enqueue(event);
  }
}

function sanitizePendingUndo(ctx: FoldContextImpl, meta: StateMeta): void {
  if (
    ctx.pendingUndo !== undefined &&
    (!Number.isSafeInteger(ctx.pendingUndo) ||
      ctx.pendingUndo <= 0 ||
      meta.checkpoints.length < ctx.pendingUndo)
  ) {
    ctx.pendingUndo = undefined;
  }
}

interface ReplaySlot {
  readonly attachment: Attachment;
  readonly base: unknown;
  draft: unknown;
}

class ReplayBatch {
  private readonly slots = new Map<Attachment, ReplaySlot>();

  constructor(private readonly owner: EventDispatcherService) {}

  apply(attachment: Attachment, applier: AttachmentApplier, event: Event2<any>): void {
    let slot = this.slots.get(attachment);
    if (slot === undefined) {
      const base: unknown = attachment.getState();
      slot = {
        attachment,
        base,
        draft: isDraftable(base) ? replayImmer.createDraft(base as Objectish) : base,
      };
      this.slots.set(attachment, slot);
    }
    const active = slot;
    const ctx = new FoldContextImpl(this.owner, true, (): unknown =>
      isDraft(active.draft) ? current(active.draft) : active.draft,
    );
    const result = applier(slot.draft, event, ctx);
    const replaced = result === nothing ? undefined : result;
    sanitizePendingUndo(ctx, attachment.meta);
    if (ctx.pendingUndo !== undefined) {
      if (replaced !== undefined && replaced !== slot.draft) {
        throw new BugIndicatingError(
          `Fold of event '${event.type}' on '${attachment.id}' both replaces state and undoes to a checkpoint`,
        );
      }
      const meta = attachment.meta;
      const targetIndex = meta.checkpoints.length - ctx.pendingUndo;
      const snapshot = meta.checkpoints[targetIndex]!;
      meta.checkpoints.length = targetIndex;
      this.resetDraft(slot, snapshot);
      return;
    }
    if (replaced !== undefined && replaced !== slot.draft) {
      this.replaceDraft(slot, replaced);
    }
    if (ctx.pendingClear) {
      attachment.meta.checkpoints.length = 0;
    }
    if (ctx.pendingCheckpoint) {
      attachment.meta.checkpoints.push(ctx.checkpointSnapshot);
    }
  }

  private resetDraft(slot: ReplaySlot, next: unknown): void {
    if (isDraft(slot.draft)) replayImmer.finishDraft(slot.draft);
    slot.draft = isDraftable(next) ? replayImmer.createDraft(next as Objectish) : next;
  }

  private replaceDraft(slot: ReplaySlot, replacement: unknown): void {
    if (isDraft(slot.draft) && isDraftable(replacement)) {
      const box = replayImmer.createDraft<[unknown]>([undefined]);
      box[0] = replacement;
      replacement = current(box)[0];
      replayImmer.finishDraft(box);
    }
    this.resetDraft(slot, replacement);
  }

  commit(): void {
    for (const slot of this.slots.values()) {
      const next: unknown = isDraft(slot.draft) ? replayImmer.finishDraft(slot.draft) : slot.draft;
      slot.draft = next;
      if (next !== slot.base) {
        slot.attachment.commit(isDraftable(next) ? freeze(next as Objectish, true) : next);
      }
    }
    this.slots.clear();
  }
}

export class EventDispatcherService extends Service implements IEventDispatcher {
  declare readonly _serviceBrand: undefined;

  private eventClasses: ReadonlyMap<string, Event2Class<any, any>>;
  private readonly stateAttachments = new Map<ReplayableStateKey<any>, Attachment>();
  private readonly stateTargets = new Map<string, Attachment[]>();
  private readonly preRestoreProjectedKeys = new Set<ReplayableStateKey<any>>();
  private readonly preRestoreProjectedAttachments = new Set<Attachment>();

  private activeModelDefs = new Map<string, AgentModelDefinition<any, any>>();
  private readonly withdrawnModelIds = new Set<string>();
  private modelTargets = new Map<string, readonly AgentModelDefinition<any, any>[]>();
  private readonly modelAttachments = new Map<
    AgentModelDefinition<any, any>,
    Attachment
  >();
  private readonly participantTargets = new Map<string, Attachment[]>();
  private readonly participantAttachments = new Map<string, Attachment>();
  private readonly commitListeners = new Map<string, Set<(event: unknown) => void>>();
  private readonly didDispatchListeners = new Map<string, Set<(event: unknown) => void>>();
  private dispatchedEvents: Event2<unknown>[] = [];

  private readonly spaceHost: AgentSpaceHost = {
    isActiveModelDefinition: (definition) =>
      this.activeModelDefs.get(definition.id) === definition,
    registerModel: (definition, model) => this.registerModel(definition, model),
    dispatchModelEvent: (event) => this.dispatch(event),
    readLegacyState: (key) => this.agentState.get(key),
    readHistory: () => this.space()?.readHistory() ?? [],
  };

  restorePhase: RestorePhase = 'new';
  private didResetInitialReplay = false;
  private dispatching = false;
  private dispatchingSince: number | undefined;
  private queueStuckWarned = false;
  private disposed = false;
  private queue: QueuedEvent[] = [];
  private drainDepth = 0;
  private readonly afterRestoreTasks = new Map<string, () => void | Promise<void>>();
  private afterRestoreStarted = false;

  constructor(
    @IWireService private readonly wire: IWireService,
    @IEventBus private readonly eventBus: IEventBus,
    @IAgentScopeContext private readonly agentScope: IAgentScopeContext | undefined,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ILogService private readonly logger: ILogService,
    @EventStateContribution view: CollectionView<EventStateContributionRecord>,
    @AgentModelContribution modelView: CollectionView<AgentModelDefinition<any, any>>,
  ) {
    super();
    this.eventClasses = collectEventClasses(view.items);
    this._register(
      view.onDidChange(() => {
        this.eventClasses = collectEventClasses(view.items);
      }),
    );
    for (const key of this.agentState.replayableKeys()) {
      this.registerStateAttachment(key, false);
    }
    this._register(
      this.agentState.onDidContributeReplayable((key) => {
        this.eventClasses = collectEventClasses(view.items);
        this.registerStateAttachment(key, this.restorePhase === 'ready');
      }),
    );
    this._register(
      this.agentState.onDidWithdrawReplayable((key) => {
        const attachment = this.stateAttachments.get(key);
        if (attachment === undefined) return;
        this.stateAttachments.delete(key);
        this.preRestoreProjectedKeys.delete(key);
        this.removeTargets(this.stateTargets, attachment);
      }),
    );
    this.refoldModels(modelView.items);
    this._register(
      modelView.onDidChange(({ added, removed }) => {
        for (const definition of removed) {
          this.withdrawnModelIds.add(definition.id);
          const attachment = this.modelAttachments.get(definition);
          if (attachment !== undefined) {
            this.modelAttachments.delete(definition);
            this.detachParticipant(attachment);
            this.space()?.retireModel(definition);
          }
        }
        for (const definition of added) {
          this.withdrawnModelIds.delete(definition.id);
        }
        this.refoldModels(modelView.items);
        this.materializeModels();
      }),
    );
    this.space()?._attachHost(this.spaceHost);
    this.materializeModels();
    if (wire.bindRetirementGuard) {
      this._register(wire.bindRetirementGuard(() => {
        if (this.disposed || this.restorePhase !== 'ready' || this.dispatching) return false;
        this.materializeModels(true);
        return true;
      }));
    }
  }

  private space(): AgentSpaceImpl | undefined {
    const space = this.agentScope?.agentContext.space;
    return space instanceof AgentSpaceImpl ? space : undefined;
  }

  private registerStateAttachment(key: ReplayableStateKey<any>, catchUp: boolean): void {
    if (this.restorePhase === 'failed') {
      throw new BugIndicatingError(
        `Replayable state '${key.name}' contributed while the event dispatcher is in phase 'failed'`,
      );
    }
    const attachment: Attachment = {
      id: key.name,
      appliers: withLegacyUndoCheckpoints(key.replayable.undoable, key.replayable.folds),
      meta: { checkpoints: [] },
      undoable: key.replayable.undoable,
      initial: key.initial(),
      getState: () => this.agentState.get(key),
      commit: (state) => { this.agentState.set(key, state); },
      key,
    };
    if (catchUp) {
      this.runInDispatchCriticalSection(() => {
        this.replayAttachment(attachment);
        this.stateAttachments.set(key, attachment);
        this.addTargets(this.stateTargets, attachment);
      });
      return;
    }
    this.stateAttachments.set(key, attachment);
    this.addTargets(this.stateTargets, attachment);
  }

  attach(participant: DurableAgentRuntimeParticipant): IDisposable {
    if (this.disposed) {
      throw new Error(`Agent runtime participant '${participant.id}' attached to a disposed event dispatcher`);
    }
    if (this.restorePhase === 'failed') {
      throw new BugIndicatingError(
        `Agent runtime participant '${participant.id}' attached while the event dispatcher is in phase 'failed'`,
      );
    }
    const base = new Map<Event2Class<any, any>, StateFold<any, any>>();
    for (const cls of participant.events) base.set(cls, participant.transition);
    const attachment: Attachment = {
      id: participant.id,
      appliers: withLegacyUndoCheckpoints(participant.undoable, base),
      meta: { checkpoints: [] },
      undoable: participant.undoable,
      initial: participant.getState(),
      getState: () => participant.getState(),
      commit: (state) => { participant.commit(state); },
      participant,
    };
    if (this.participantAttachments.has(attachment.id)) {
      throw new BugIndicatingError(`Durable participant '${attachment.id}' is already attached`);
    }
    if (this.restorePhase === 'ready') {
      let replayed = false;
      try {
        this.runInDispatchCriticalSection(() => {
          this.replayAttachment(attachment);
          replayed = true;
          this.participantAttachments.set(attachment.id, attachment);
          this.addTargets(this.participantTargets, attachment);
          this.notifyDidReplay([attachment], { ok: true });
        });
      } catch (error) {
        if (!replayed) this.notifyDidReplay([attachment], { ok: false });
        throw error;
      }
      return toDisposable(() => { this.detachParticipant(attachment); });
    }
    this.participantAttachments.set(attachment.id, attachment);
    this.addTargets(this.participantTargets, attachment);
    return toDisposable(() => { this.detachParticipant(attachment); });
  }

  private addTargets(index: Map<string, Attachment[]>, attachment: Attachment): void {
    for (const cls of attachment.appliers.keys()) {
      const list = index.get(cls.type) ?? [];
      list.push(attachment);
      index.set(cls.type, list);
    }
  }

  private removeTargets(index: Map<string, Attachment[]>, attachment: Attachment): void {
    for (const cls of attachment.appliers.keys()) {
      const list = index.get(cls.type);
      if (list === undefined) continue;
      const next = list.filter((candidate) => candidate !== attachment);
      if (next.length === 0) index.delete(cls.type);
      else index.set(cls.type, next);
    }
  }

  private detachParticipant(attachment: Attachment): void {
    if (this.participantAttachments.get(attachment.id) !== attachment) return;
    this.participantAttachments.delete(attachment.id);
    this.preRestoreProjectedAttachments.delete(attachment);
    this.removeTargets(this.participantTargets, attachment);
  }

  onDidCommit<P, E extends Event2<P>>(
    cls: Event2Class<P, E>,
    listener: (event: E) => void,
  ): IDisposable {
    if (!cls.durable) {
      throw new BugIndicatingError(`Commit listener requires a durable event class, received '${cls.type}'`);
    }
    const entry = listener as (event: unknown) => void;
    const listeners = this.commitListeners.get(cls.type) ?? new Set();
    listeners.add(entry);
    this.commitListeners.set(cls.type, listeners);
    return toDisposable(() => {
      const current = this.commitListeners.get(cls.type);
      if (current === undefined) return;
      current.delete(entry);
      if (current.size === 0) this.commitListeners.delete(cls.type);
    });
  }

  onDidDispatch<P, E extends Event2<P>>(
    cls: Event2Class<P, E>,
    listener: (event: E) => void,
  ): IDisposable {
    if (!cls.durable) {
      throw new BugIndicatingError(`Dispatch listener requires a durable event class, received '${cls.type}'`);
    }
    const entry = listener as (event: unknown) => void;
    const listeners = this.didDispatchListeners.get(cls.type) ?? new Set();
    listeners.add(entry);
    this.didDispatchListeners.set(cls.type, listeners);
    return toDisposable(() => {
      const current = this.didDispatchListeners.get(cls.type);
      if (current === undefined) return;
      current.delete(entry);
      if (current.size === 0) this.didDispatchListeners.delete(cls.type);
    });
  }

  private refoldModels(records: readonly AgentModelDefinition<any, any>[]): void {
    const defs = new Map<string, AgentModelDefinition<any, any>>();
    for (const definition of agentModelDefinitions()) {
      if (!this.withdrawnModelIds.has(definition.id)) defs.set(definition.id, definition);
    }
    for (const definition of records) defs.set(definition.id, definition);
    this.activeModelDefs = defs;
    this.rebuildModelTargets();
  }

  private rebuildModelTargets(): void {
    const targets = new Map<string, AgentModelDefinition<any, any>[]>();
    const add = (type: string, definition: AgentModelDefinition<any, any>): void => {
      const list = targets.get(type);
      if (list === undefined) {
        targets.set(type, [definition]);
        return;
      }
      if (!list.includes(definition)) list.push(definition);
    };
    const domainOwners = new Map<string, AgentModelDefinition<any, any>>();
    for (const definition of this.activeModelDefs.values()) {
      for (const cls of definition.events) {
        const owner = domainOwners.get(cls.type);
        if (owner !== undefined && owner !== definition) {
          throw new BugIndicatingError(
            `Event '${cls.type}' is applied by both agent models '${owner.id}' and '${definition.id}'`,
          );
        }
        domainOwners.set(cls.type, definition);
        add(cls.type, definition);
      }
    }
    for (const [definition, attachment] of this.modelAttachments) {
      if (this.activeModelDefs.get(definition.id) !== definition) continue;
      for (const cls of attachment.appliers.keys()) add(cls.type, definition);
    }
    this.modelTargets = targets;
  }

  private materializeModels(includeJournal = false): void {
    const space = this.space();
    if (space === undefined) return;
    for (const definition of this.activeModelDefs.values()) {
      if ((!definition.undoable && !includeJournal) || this.modelAttachments.has(definition)) continue;
      space.ensureModel(definition);
    }
  }

  private registerModel(
    definition: AgentModelDefinition<any, any>,
    model: AgentModel<any>,
  ): void {
    if (this.modelAttachments.has(definition)) return;
    const base = new Map<Event2Class<any, any>, StateFold<any, any>>();
    for (const [cls, applier] of model._appliersTable()) {
      base.set(cls, (state, event, ctx) => {
        model._enterWindow(state, ctx);
        let windowResult: ReturnType<AgentModel<any>['_exitWindow']>;
        try {
          applier.call(model, event);
        } finally {
          windowResult = model._exitWindow();
        }
        return windowResult.replaced ? windowResult.replacement : undefined;
      });
    }
    const appliers = withLegacyUndoCheckpoints(definition.undoable, base);
    const attachment: Attachment = {
      id: definition.id,
      appliers,
      meta: { checkpoints: [] },
      undoable: definition.undoable,
      initial: model._state(),
      getState: () => model._state(),
      commit: (state) => { model._commitState(state); },
    };
    if (this.restorePhase === 'ready') {
      this.runInDispatchCriticalSection(() => {
        this.replayAttachment(attachment);
        this.modelAttachments.set(definition, attachment);
        this.participantAttachments.set(attachment.id, attachment);
        this.addTargets(this.participantTargets, attachment);
        this.rebuildModelTargets();
      });
      return;
    }
    this.modelAttachments.set(definition, attachment);
    this.participantAttachments.set(attachment.id, attachment);
    this.addTargets(this.participantTargets, attachment);
    this.rebuildModelTargets();
  }

  private materializeModel(definition: AgentModelDefinition<any, any>): Attachment {
    const space = this.space();
    if (space === undefined) {
      throw new BugIndicatingError(
        `Agent model '${definition.id}' cannot materialize without an agent space`,
      );
    }
    space.ensureModel(definition);
    const attachment = this.modelAttachments.get(definition);
    if (attachment === undefined) {
      throw new BugIndicatingError(`Agent model '${definition.id}' failed to attach`);
    }
    return attachment;
  }

  dispatch(event: Event2<any>): Promise<void> {
    const cls = event.constructor as Event2Class;
    if (
      cls.agentDomain &&
      (this.agentScope === undefined ||
        (event as Event2<any> & AgentDomainTrait).agentId !== this.agentScope.agentId)
    ) {
      return Promise.reject(
        new Error(`Agent event '${event.type}' does not match dispatcher lifecycle context`),
      );
    }
    if (this.dispatching) {
      if (
        !this.queueStuckWarned &&
        this.dispatchingSince !== undefined &&
        Date.now() - this.dispatchingSince > DISPATCH_STUCK_WARN_MS
      ) {
        this.queueStuckWarned = true;
        this.logger.warn('event dispatch is stuck; queueing event behind it', {
          agentId: this.agentScope?.agentId,
          event: event.type,
          waitingMs: Date.now() - this.dispatchingSince,
        });
      }
      return new Promise<void>((resolve, reject) => {
        this.queue.push({ event, resolve, reject });
      });
    }
    if ((event.type === 'turn.steer' || event.type === 'context.undo') && this.wire.needsReplayForAppend?.(event.serialize())) {
      return this.dispatchWithHistory(event);
    }
    try {
      this.runInDispatchCriticalSection(() => this.executeEvent(event));
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private async dispatchWithHistory(event: Event2<unknown>): Promise<void> {
    this.dispatching = true;
    this.dispatchingSince = Date.now();
    try {
      await this.wire.withReplayView(() => {
        this.dispatching = false;
        this.runInDispatchCriticalSection(() => this.executeEvent(event));
      });
    } catch (error) {
      if (this.dispatching) {
        this.dispatching = false;
        this.dispatchingSince = undefined;
        this.queueStuckWarned = false;
        for (const entry of this.queue.splice(0)) entry.reject(error);
      }
      throw error;
    }
  }

  private runInDispatchCriticalSection<T>(action: () => T): T {
    if (this.dispatching) return action();
    this.dispatching = true;
    this.dispatchingSince = Date.now();
    try {
      const result = action();
      this.drainQueue();
      return result;
    } catch (error) {
      for (const entry of this.queue.splice(0)) {
        entry.reject(error);
      }
      throw error;
    } finally {
      this.queue.length = 0;
      this.dispatching = false;
      this.dispatchingSince = undefined;
      this.queueStuckWarned = false;
      this.drainDepth = 0;
      this.notifyDidDispatch();
    }
  }

  private notifyDidDispatch(): void {
    if (this.dispatchedEvents.length === 0) return;
    const dispatched = this.dispatchedEvents.splice(0);
    for (const event of dispatched) {
      const listeners = this.didDispatchListeners.get(event.type);
      if (listeners === undefined) continue;
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          onUnexpectedError(error);
        }
      }
    }
  }

  private drainQueue(): void {
    while (this.queue.length > 0) {
      if (++this.drainDepth > MAX_DRAIN) {
        throw new CycleError(
          this.drainDepth,
          this.queue.map((entry) => entry.event.type),
        );
      }
      const entry = this.queue.shift()!;
      try {
        this.executeEvent(entry.event);
        entry.resolve();
      } catch (error) {
        entry.reject(error);
        throw error;
      }
    }
  }

  enqueue(event: Event2<any>): void {
    this.queue.push({
      event,
      resolve: () => {},
      reject: (error: unknown) => onUnexpectedError(error),
    });
  }

  private prepareAttachment(
    attachment: Attachment,
    applier: AttachmentApplier,
    event: Event2<any>,
  ): PreparedAttachment {
    const ctx = new FoldContextImpl(this, false, () => attachment.getState());
    const next: unknown = produce(
      attachment.getState(),
      (draft: any) => applier(draft, event, ctx),
    );
    return { attachment, next };
  }

  private executeEvent(event: Event2<any>, replayUndoable?: boolean, batch?: ReplayBatch): void {
    const cls = event.constructor as Event2Class;
    if (batch !== undefined) {
      const stateTargets = this.stateTargets.get(event.type);
      if (stateTargets !== undefined) {
        for (const attachment of stateTargets) {
          if (attachment.undoable !== replayUndoable) continue;
          const applier = attachment.appliers.get(cls);
          if (applier !== undefined) batch.apply(attachment, applier, event);
        }
      }
      const modelTargets = this.modelTargets.get(event.type);
      if (modelTargets !== undefined) {
        for (const definition of modelTargets) {
          if (definition.undoable !== replayUndoable) continue;
          if (!this.modelAttachments.has(definition)) this.materializeModel(definition);
        }
      }
      const participantTargets = this.participantTargets.get(event.type);
      if (participantTargets !== undefined) {
        for (const attachment of participantTargets) {
          if (attachment.undoable !== replayUndoable) continue;
          const applier = attachment.appliers.get(cls);
          if (applier !== undefined) batch.apply(attachment, applier, event);
        }
      }
      return;
    }
    const preparedStates: PreparedAttachment[] = [];
    const stateTargets = this.stateTargets.get(event.type);
    if (stateTargets !== undefined) {
      for (const attachment of stateTargets) {
        const applier = attachment.appliers.get(cls);
        if (applier === undefined) continue;
        preparedStates.push(this.prepareAttachment(attachment, applier, event));
      }
    }
    const modelTargets = this.modelTargets.get(event.type);
    if (modelTargets !== undefined) {
      for (const definition of modelTargets) {
        if (!this.modelAttachments.has(definition)) this.materializeModel(definition);
      }
    }
    const preparedParticipants: PreparedAttachment[] = [];
    const participantTargets = this.participantTargets.get(event.type);
    if (participantTargets !== undefined) {
      for (const attachment of participantTargets) {
        const applier = attachment.appliers.get(cls);
        if (applier === undefined) continue;
        preparedParticipants.push(this.prepareAttachment(attachment, applier, event));
      }
    }
    for (const p of preparedStates) p.attachment.commit(p.next);
    for (const p of preparedParticipants) p.attachment.commit(p.next);
    if (!this.didResetInitialReplay && cls.durable) {
      for (const p of preparedStates) {
        if (p.attachment.key !== undefined) this.preRestoreProjectedKeys.add(p.attachment.key);
      }
      for (const p of preparedParticipants) this.preRestoreProjectedAttachments.add(p.attachment);
    }
    if (cls.durable) {
      this.wire.appendRecord(event.serialize(), cls.dehydrate);
      const listeners = this.commitListeners.get(event.type);
      if (listeners !== undefined) {
        for (const listener of listeners) {
          try {
            listener(event);
          } catch (error) {
            onUnexpectedError(error);
          }
        }
      }
    }
    if (this.didDispatchListeners.has(event.type)) this.dispatchedEvents.push(event);
    const observable = cls.observable ||
      (event instanceof ContextAppendMessage && event.message.origin?.kind === 'task');
    if (observable && !this.disposed) {
      this.eventBus.publish(event, this.agentScope?.agentContext);
    }
  }

  private replayAttachment(attachment: Attachment): void {
    const types = new Set(Array.from(attachment.appliers.keys(), (cls) => cls.type));
    const records = attachment.undoable
      ? this.wire.readRestorableChain()
      : this.wire.readJournalChain(types);
    const batch = new ReplayBatch(this);
    try {
      for (const record of records) {
        if (record.type === 'metadata' || !types.has(record.type)) continue;
        const resolved = this.resolveRecord(record);
        if (resolved.event === undefined) {
          if (resolved.cls !== undefined) this.reportSkippedRecord(record.type, 0, true);
          continue;
        }
        const applier = attachment.appliers.get(resolved.event.constructor as Event2Class);
        if (applier !== undefined) batch.apply(attachment, applier, resolved.event);
      }
    } finally {
      batch.commit();
    }
    const current: unknown = attachment.getState();
    if (!Object.isFrozen(current)) attachment.commit(freeze(current as Objectish, true));
  }

  afterRestore(id: string, task: () => void | Promise<void>): IDisposable {
    if (this.disposed) {
      throw new Error(`After-restore task '${id}' registered on a disposed event dispatcher`);
    }
    if (this.restorePhase === 'failed') {
      throw new BugIndicatingError(
        `After-restore task '${id}' registered while the event dispatcher is in phase 'failed'`,
      );
    }
    if (this.afterRestoreStarted) {
      throw new BugIndicatingError(`afterRestore("${id}") must be registered before restore`);
    }
    if (this.afterRestoreTasks.has(id)) {
      throw new BugIndicatingError(`duplicate afterRestore registration "${id}"`);
    }
    this.afterRestoreTasks.set(id, task);
    return toDisposable(() => {
      if (!this.afterRestoreStarted) this.afterRestoreTasks.delete(id);
    });
  }

  private invokeAfterRestoreTask(task: () => void | Promise<void>): Promise<void> {
    try {
      return Promise.resolve(task());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async runAfterRestoreBarrier(): Promise<void> {
    this.afterRestoreStarted = true;
    const tasks = [...this.afterRestoreTasks.values()];
    this.afterRestoreTasks.clear();
    const settled = await Promise.allSettled(tasks.map((task) => this.invokeAfterRestoreTask(task)));
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  override dispose(): void {
    this.disposed = true;
    this.space()?._detachHost(this.spaceHost);
    super.dispose();
  }

  async prepareAttach<T>(attach: () => T): Promise<T> {
    if (this.restorePhase !== 'ready' || !this.wire.retiredThrough) return attach();
    return this.wire.withReplayView(attach);
  }

  async restore(): Promise<void> {
    if (this.restorePhase === 'restoring') {
      throw new BugIndicatingError(
        `Agent state restore called while phase is ${this.restorePhase}`,
      );
    }
    const rerun = this.restorePhase !== 'new';
    this.restorePhase = 'restoring';
    if (rerun) {
      this.dispatching = true;
      this.dispatchingSince = Date.now();
    }
    let replayed = false;
    try {
      if (rerun) {
        await this.wire.flush();
        this.notifyWillReplay();
      } else {
        await this.wire.ensureOpened();
      }
      const replay = (chains: WireRestoreChains) => {
        this.didResetInitialReplay = true;
        this.resetReplayState(!rerun);
        this.replayRecords(chains);
        this.restorePhase = 'ready';
      };
      if (this.wire.retiredThrough) await this.wire.withReplayView(replay);
      else useReplayView(this.wire.readRestoreChains(), replay);
      if (!this.afterRestoreStarted) {
        await this.runAfterRestoreBarrier();
      }
      replayed = true;
      this.notifyDidReplay(this.participantAttachments.values(), { ok: true });
      if (rerun) {
        this.drainQueue();
      }
    } catch (error) {
      this.restorePhase = 'failed';
      if (rerun) {
        for (const entry of this.queue.splice(0)) entry.reject(error);
      }
      if (!replayed) this.notifyDidReplay(this.participantAttachments.values(), { ok: false });
      throw error;
    } finally {
      if (rerun) {
        this.queue.length = 0;
        this.dispatching = false;
        this.dispatchingSince = undefined;
        this.queueStuckWarned = false;
        this.drainDepth = 0;
        this.notifyDidDispatch();
      }
    }
  }

  private notifyWillReplay(): void {
    for (const attachment of this.participantAttachments.values()) {
      try {
        attachment.participant?.onWillReplay?.();
      } catch (error) {
        onUnexpectedError(error);
      }
    }
  }

  private notifyDidReplay(attachments: Iterable<Attachment>, outcome: ReplayOutcome): void {
    for (const attachment of attachments) {
      const participant = attachment.participant;
      if (participant?.onDidReplay === undefined) continue;
      try {
        participant.onDidReplay(attachment.getState(), outcome);
      } catch (error) {
        onUnexpectedError(error);
      }
    }
  }

  private resetReplayState(initial: boolean): void {
    for (const [key, attachment] of this.stateAttachments) {
      if (!initial || this.preRestoreProjectedKeys.has(key)) {
        attachment.commit(attachment.initial);
        attachment.meta.checkpoints.length = 0;
      }
    }
    for (const attachment of this.participantAttachments.values()) {
      if (initial && !this.preRestoreProjectedAttachments.has(attachment)) continue;
      attachment.commit(attachment.initial);
      attachment.meta.checkpoints.length = 0;
    }
    if (!initial) {
      for (const attachment of this.stateAttachments.values()) {
        attachment.meta.checkpoints.length = 0;
      }
      return;
    }
    this.preRestoreProjectedKeys.clear();
    this.preRestoreProjectedAttachments.clear();
  }

  private replayRecords(chains: WireRestoreChains): void {
    const resolved = new Map<WireRecord, ResolvedRecord>();
    const batch = new ReplayBatch(this);
    try {
      this.replayPass(chains.restorable, true, resolved, batch);
      this.replayPass(chains.journal, false, resolved, batch);
    } finally {
      batch.commit();
    }
  }

  private replayPass(
    records: readonly WireRecord[],
    undoable: boolean,
    resolved: Map<WireRecord, ResolvedRecord>,
    batch: ReplayBatch,
  ): void {
    let recordIndex = 0;
    for (const record of records) {
      if (record.type === 'metadata') continue;
      let entry = resolved.get(record);
      if (entry === undefined) {
        entry = this.resolveRecord(record);
        resolved.set(record, entry);
      }
      if (entry.event === undefined) {
        if (!undoable) {
          if (entry.cls === undefined) {
            if (
              !UNREPORTED_WIRE_RECORD_TYPES.has(record.type) &&
              !isHumanRecordType(record.type)
            ) {
              this.reportSkippedRecord(record.type, recordIndex, false);
            }
          } else {
            this.reportSkippedRecord(record.type, recordIndex, true);
          }
        }
        recordIndex++;
        continue;
      }
      this.executeEvent(entry.event, undoable, batch);
      recordIndex++;
    }
  }

  private resolveRecord(record: WireRecord): ResolvedRecord {
    const cls = this.eventClasses.get(record.type);
    if (cls === undefined) {
      return { cls: undefined, event: undefined };
    }
    let eventRecord = record;
    if (cls.agentDomain) {
      if (this.agentScope === undefined) {
        return { cls, event: undefined };
      }
      const recordAgentId = record['agentId'];
      if (recordAgentId === undefined) {
        eventRecord = { ...record, agentId: this.agentScope.agentId };
      } else if (recordAgentId !== this.agentScope.agentId) {
        return { cls, event: undefined };
      }
    }
    return { cls, event: event2FromRecord(cls, eventRecord) };
  }

  private reportSkippedRecord(type: string, index: number, malformed: boolean): void {
    const message = malformed
      ? `Malformed wire record type '${type}' skipped during restore`
      : `Unknown wire record type '${type}' skipped during restore`;
    if (malformed) {
      onUnexpectedError(
        new WireError(WireErrors.codes.WIRE_UNKNOWN_RECORD, message, { details: { type, index } }),
      );
      return;
    }
    this.logger.warn(message, { code: WireErrors.codes.WIRE_UNKNOWN_RECORD, type, index });
  }

  async flush(): Promise<void> {
    await this.wire.flush();
  }
}
