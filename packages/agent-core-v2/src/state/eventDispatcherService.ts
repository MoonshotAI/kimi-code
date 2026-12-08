import { freeze, Immer, produce } from 'immer';

import { BugIndicatingError } from '#/_base/errors/errors';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ILogService } from '#/_base/log/log';
import { Service } from '#/_base/di/service';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { type CollectionView } from '#/_base/di/collection';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { AgentSpaceImpl, type AgentSpaceHost } from '#/agent/agentContext/agentSpace';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  event2FromRecord,
  type AgentDomainTrait,
  type Event2,
  type Event2Class,
} from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { OrderedHookSlot } from '#/hooks';
import { IWireService } from '#/wire/wire';
import { WireError, WireErrors } from '#/wire/errors';
import { ContextAppendMessage } from '#/agent/contextMemory/contextEvents';
import { isHumanRecordType } from '#/wire/human';
import { AGENT_SWITCHED_TYPE } from '#/wire/tree/index';
import type { PartsTransformer, WireRecord } from '#/wire/record';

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
  expandedModelAppliers,
  expandedRuntimeFolds,
  type EventApplier,
  type StateFold,
  type FoldContext,
  type ReplayableStateKey,
} from './state';
import {
  EventStateContribution,
  foldEventStateContributions,
  type EventStateContributionRecord,
  type FoldedEventStateRegistry,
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

interface PreparedFold {
  readonly key: ReplayableStateKey<any>;
  readonly meta: StateMeta;
  readonly ctx: FoldContextImpl;
  readonly next: any;
}

type ParticipantApplier = (
  state: any,
  event: Event2<any>,
  ctx: FoldContextImpl,
) => unknown;

interface ParticipantAttachment {
  readonly id: string;
  readonly appliers: ReadonlyMap<Event2Class<any, any>, ParticipantApplier>;
  readonly meta: StateMeta;
  readonly undoable: boolean;
  readonly mutableReplay: boolean;
  readonly initial: unknown;
  readonly getState: () => any;
  readonly commit: (state: any) => void;
  readonly participant?: DurableAgentRuntimeParticipant;
}

interface PreparedParticipant {
  readonly attachment: ParticipantAttachment;
  readonly ctx: FoldContextImpl;
  readonly next: any;
}

interface ResolvedRecord {
  readonly cls: Event2Class<any, any> | undefined;
  readonly event: Event2<any> | undefined;
}

class FoldContextImpl implements FoldContext {
  pendingCheckpoint = false;
  pendingClear = false;
  pendingUndo: number | undefined;

  constructor(
    private readonly owner: EventDispatcherService,
    readonly silent: boolean,
  ) {}

  checkpoint(): void {
    if (!this.silent) return;
    this.pendingCheckpoint = true;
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

export class EventDispatcherService extends Service implements IEventDispatcher {
  declare readonly _serviceBrand: undefined;

  readonly hooks: IEventDispatcher['hooks'] = {
    onDidRestore: new OrderedHookSlot(),
  };

  private readonly metas = new Map<ReplayableStateKey<any>, StateMeta>();
  private readonly replayFreshKeys = new Set<ReplayableStateKey<any>>();
  private readonly replayFreshAttachments = new Set<ParticipantAttachment>();
  private readonly replayMutableStates = new Map<ReplayableStateKey<any>, any>();
  private readonly replayMutableParticipants = new Map<ParticipantAttachment, any>();
  private readonly preRestoreProjectedKeys = new Set<ReplayableStateKey<any>>();
  private readonly preRestoreProjectedAttachments = new Set<ParticipantAttachment>();
  private folded: FoldedEventStateRegistry;

  private activeModelDefs = new Map<string, AgentModelDefinition<any, any>>();
  private readonly withdrawnModelIds = new Set<string>();
  private modelTargets = new Map<string, readonly AgentModelDefinition<any, any>[]>();
  private readonly modelAttachments = new Map<
    AgentModelDefinition<any, any>,
    ParticipantAttachment
  >();
  private readonly participantTargets = new Map<string, ParticipantAttachment[]>();
  private readonly participantAttachments = new Map<string, ParticipantAttachment>();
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
  private dispatching = false;
  private lateAttachmentTail: Promise<void> | undefined;
  private dispatchingSince: number | undefined;
  private queueStuckWarned = false;
  private disposed = false;
  private queue: QueuedEvent[] = [];
  private drainDepth = 0;
  private didRunRestoreHooks = false;
  private readonly restoreWaiters = new Set<() => void>();
  private lateAttachments: Array<{
    readonly participant: DurableAgentRuntimeParticipant;
    readonly resolve: (disposable: IDisposable) => void;
    readonly reject: (error: unknown) => void;
  }> = [];

  constructor(
    @IWireService private readonly wire: IWireService,
    @IEventBus private readonly eventBus: IEventBus,
    @IAgentScopeContext private readonly agentScope: IAgentScopeContext | undefined,
    @IAgentBlobService private readonly blobService: IAgentBlobService,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ILogService private readonly logger: ILogService,
    @EventStateContribution view: CollectionView<EventStateContributionRecord>,
    @AgentModelContribution modelView: CollectionView<AgentModelDefinition<any, any>>,
  ) {
    super();
    this.folded = this.foldContributions(view);
    this._register(
      view.onDidChange(() => {
        this.folded = this.foldContributions(view);
      }),
    );
    this._register(
      this.agentState.onDidContributeReplayable((key) => {
        if (this.restorePhase !== 'new') {
          throw new BugIndicatingError(
            `Replayable state '${key.name}' contributed while the event dispatcher is in phase '${this.restorePhase}'; replayable state owners must contribute before restore`,
          );
        }
        this.folded = this.foldContributions(view);
      }),
    );
    this._register(
      this.agentState.onDidWithdrawReplayable((key) => {
        this.metas.delete(key);
        this.folded = this.foldContributions(view);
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
        this.materializeUndoableModels();
      }),
    );
    this.space()?._attachHost(this.spaceHost);
    this.materializeUndoableModels();
  }

  private space(): AgentSpaceImpl | undefined {
    const space = this.agentScope?.agentContext.space;
    return space instanceof AgentSpaceImpl ? space : undefined;
  }

  private foldContributions(
    view: CollectionView<EventStateContributionRecord>,
  ): FoldedEventStateRegistry {
    return foldEventStateContributions(view.items, this.agentState.replayableKeys());
  }

  attach(participant: DurableAgentRuntimeParticipant): IDisposable {
    if (this.restorePhase !== 'new') {
      throw new BugIndicatingError(
        `Agent runtime participant '${participant.id}' attached while the event dispatcher is in phase '${this.restorePhase}'; durable runtime owners must attach before restore`,
      );
    }
    const attachment = this.buildParticipantAttachment(participant);
    this.attachParticipant(attachment);
    return toDisposable(() => { this.detachParticipant(attachment); });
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

  async attachLate(participant: DurableAgentRuntimeParticipant): Promise<IDisposable> {
    if (this.restorePhase === 'restoring') {
      return new Promise<IDisposable>((resolve, reject) => {
        this.lateAttachments.push({ participant, resolve, reject });
      });
    }
    if (this.restorePhase !== 'ready') {
      throw new BugIndicatingError(
        `Agent runtime participant '${participant.id}' late-attached while the event dispatcher is in phase '${this.restorePhase}'; late attach requires a restored dispatcher`,
      );
    }
    const previous = this.lateAttachmentTail;
    const pending = previous === undefined
      ? this.attachLateNow(participant)
      : previous.then(() => this.attachLateNow(participant));
    const settled = pending.then(() => {}, () => {});
    this.lateAttachmentTail = settled;
    void settled.then(() => {
      if (this.lateAttachmentTail === settled) this.lateAttachmentTail = undefined;
    });
    return pending;
  }

  private async attachLateNow(participant: DurableAgentRuntimeParticipant): Promise<IDisposable> {
    if (this.disposed) {
      throw new Error(`Agent runtime participant '${participant.id}' late-attached to a disposed event dispatcher`);
    }
    const attachment = this.buildParticipantAttachment(participant);
    this.dispatching = true;
    this.dispatchingSince = Date.now();
    let replayFailure: { error: unknown } | undefined;
    try {
      await this.wire.flush();
      const stream = participant.undoable
        ? this.wire.readRestorable()
        : this.wire.readJournal();
      for await (const record of stream) {
        if (record.type === 'metadata') continue;
        const cls = this.folded.events.get(record.type);
        if (cls === undefined) continue;
        let eventRecord = record;
        if (cls.agentDomain) {
          if (this.agentScope === undefined) continue;
          const recordAgentId = record['agentId'];
          if (recordAgentId === undefined) eventRecord = { ...record, agentId: this.agentScope.agentId };
          else if (recordAgentId !== this.agentScope.agentId) continue;
        }
        const event = event2FromRecord(cls, eventRecord);
        if (event === undefined) continue;
        const applier = attachment.appliers.get(event.constructor as Event2Class);
        if (applier === undefined) continue;
        if (attachment.mutableReplay) {
          const prepared = this.prepareMutableParticipantEvent(attachment, applier, event);
          this.commitParticipant(attachment, prepared.ctx, prepared.next);
          continue;
        }
        const ctx = new FoldContextImpl(this, true);
        const next = produce(
          structuredClone(attachment.getState()),
          (draft: any) => applier(draft, event, ctx),
        );
        if (ctx.pendingUndo !== undefined && next !== attachment.getState()) {
          throw new BugIndicatingError(
            `Fold of event '${event.type}' on durable participant '${attachment.id}' both mutates and undoes to a checkpoint`,
          );
        }
        sanitizePendingUndo(ctx, attachment.meta);
        this.commitParticipant(attachment, ctx, next);
      }
      if (attachment.mutableReplay) {
        if (this.replayFreshAttachments.delete(attachment)) {
          this.freezeMutableParticipant(attachment);
        } else {
          this.replayMutableParticipants.delete(attachment);
        }
      }
      this.attachParticipant(attachment);
    } catch (error) {
      this.replayFreshAttachments.delete(attachment);
      this.replayMutableParticipants.delete(attachment);
      replayFailure = { error };
    }
    this.notifyDidReplay([attachment], { ok: replayFailure === undefined });
    try {
      if (this.restorePhase !== 'restoring') this.drainQueue();
    } catch (error) {
      for (const entry of this.queue.splice(0)) entry.reject(error);
      throw error;
    } finally {
      if (this.restorePhase !== 'restoring') {
        this.queue.length = 0;
        this.dispatching = false;
        this.dispatchingSince = undefined;
        this.queueStuckWarned = false;
        this.drainDepth = 0;
        this.notifyDidDispatch();
      }
    }
    if (replayFailure !== undefined) throw replayFailure.error;
    return toDisposable(() => { this.detachParticipant(attachment); });
  }

  private buildParticipantAttachment(
    participant: DurableAgentRuntimeParticipant,
  ): ParticipantAttachment {
    const mutableReplay = participant.mutableReplay === true;
    if (mutableReplay && participant.undoable && participant.onUndo === undefined) {
      throw new BugIndicatingError(
        `Durable participant '${participant.id}' requires custom onUndo for mutable replay`,
      );
    }
    const base = new Map<Event2Class<any, any>, StateFold<any, any>>();
    for (const cls of participant.events) base.set(cls, participant.transition);
    const folds = expandedRuntimeFolds(
      participant.id,
      participant.undoable,
      base,
      participant.onUndo,
    );
    const appliers = new Map<Event2Class<any, any>, ParticipantApplier>();
    for (const [cls, fold] of folds) {
      appliers.set(cls, (state, event, ctx) => fold(state, event, ctx));
    }
    return {
      id: participant.id,
      appliers,
      meta: { checkpoints: [] },
      undoable: participant.undoable,
      mutableReplay,
      initial: participant.getState(),
      getState: () => participant.getState(),
      commit: (state) => { participant.commit(state); },
      participant,
    };
  }

  private attachParticipant(attachment: ParticipantAttachment): void {
    if (this.participantAttachments.has(attachment.id)) {
      throw new BugIndicatingError(`Durable participant '${attachment.id}' is already attached`);
    }
    this.participantAttachments.set(attachment.id, attachment);
    for (const cls of attachment.appliers.keys()) {
      const list = this.participantTargets.get(cls.type) ?? [];
      list.push(attachment);
      this.participantTargets.set(cls.type, list);
    }
  }

  private detachParticipant(attachment: ParticipantAttachment): void {
    if (this.participantAttachments.get(attachment.id) !== attachment) return;
    this.participantAttachments.delete(attachment.id);
    this.replayMutableParticipants.delete(attachment);
    this.replayFreshAttachments.delete(attachment);
    this.preRestoreProjectedAttachments.delete(attachment);
    for (const cls of attachment.appliers.keys()) {
      const list = this.participantTargets.get(cls.type);
      if (list === undefined) continue;
      const next = list.filter((candidate) => candidate !== attachment);
      if (next.length === 0) this.participantTargets.delete(cls.type);
      else this.participantTargets.set(cls.type, next);
    }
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

  private materializeUndoableModels(): void {
    const space = this.space();
    if (space === undefined) return;
    for (const definition of this.activeModelDefs.values()) {
      if (!definition.undoable || this.modelAttachments.has(definition)) continue;
      space.ensureModel(definition);
    }
  }

  private registerModel(
    definition: AgentModelDefinition<any, any>,
    model: AgentModel<any>,
  ): void {
    if (this.modelAttachments.has(definition)) return;
    const domainAppliers = new Map<Event2Class<any, any>, EventApplier>();
    for (const [cls, applier] of model._appliersTable()) {
      domainAppliers.set(cls, (event) => applier.call(model, event));
    }
    const customUndo =
      model.onUndo === undefined ? undefined : (count: number): void => model.onUndo!(count);
    const expanded = expandedModelAppliers(
      definition.id,
      definition.undoable,
      domainAppliers,
      customUndo,
    );
    const appliers = new Map<Event2Class<any, any>, ParticipantApplier>();
    for (const [cls, applier] of expanded) {
      appliers.set(cls, (state, event, ctx) => {
        model._enterWindow(state, ctx);
        let windowResult: ReturnType<AgentModel<any>['_exitWindow']>;
        try {
          applier(event, ctx);
        } finally {
          windowResult = model._exitWindow();
        }
        return windowResult.replaced ? windowResult.replacement : undefined;
      });
    }
    const attachment: ParticipantAttachment = {
      id: definition.id,
      appliers,
      meta: { checkpoints: [] },
      undoable: definition.undoable,
      mutableReplay: false,
      initial: model._state(),
      getState: () => model._state(),
      commit: (state) => { model._commitState(state); },
    };
    this.attachParticipant(attachment);
    this.modelAttachments.set(definition, attachment);
    this.rebuildModelTargets();
  }

  private materializeModel(definition: AgentModelDefinition<any, any>): ParticipantAttachment {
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
    this.dispatching = true;
    this.dispatchingSince = Date.now();
    let failure: { readonly error: unknown } | undefined;
    try {
      this.runDispatch(event);
      this.drainQueue();
    } catch (error) {
      for (const entry of this.queue.splice(0)) {
        entry.reject(error);
      }
      failure = { error };
    } finally {
      this.queue.length = 0;
      this.dispatching = false;
      this.dispatchingSince = undefined;
      this.queueStuckWarned = false;
      this.drainDepth = 0;
    }
    this.notifyDidDispatch();
    if (failure !== undefined) return Promise.reject(failure.error);
    return Promise.resolve();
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
        this.runDispatch(entry.event);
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

  private runDispatch(event: Event2<any>): void {
    this.executeEvent(event, false);
  }

  private executeEvent(event: Event2<any>, silent: boolean, replayUndoable?: boolean): void {
    const produceFor = silent ? replayImmer.produce : produce;
    const folds = this.folded.folds.get(event.type);
    const prepared: PreparedFold[] = [];
    if (folds !== undefined) {
      for (const { key, fold } of folds) {
        if (
          replayUndoable !== undefined &&
          (key.replayable.undoable !== undefined) !== replayUndoable
        ) {
          continue;
        }
        const meta = this.ensureMeta(key);
        const ctx = new FoldContextImpl(this, silent);
        const staged = this.replayMutableStates.has(key);
        if (!silent && staged) this.agentState.set(key, this.replayMutableStates.get(key));
        const current = staged ? this.replayMutableStates.get(key) : this.agentState.get(key);
        const mutableReplay = silent && staged && !Object.isFrozen(current);
        const produced = mutableReplay
          ? fold(current, event, ctx)
          : produceFor(current, (draft: any) => fold(draft, event, ctx));
        const next = mutableReplay && produced === undefined ? current : produced;
        if (ctx.pendingUndo !== undefined && next !== current) {
          throw new BugIndicatingError(
            `Fold of event '${event.type}' on state '${key.name}' both mutates and undoes to a checkpoint`,
          );
        }
        sanitizePendingUndo(ctx, meta);
        if (silent && staged && (ctx.pendingCheckpoint || ctx.pendingUndo !== undefined)) {
          throw new BugIndicatingError(
            `State key '${key.name}' cannot use checkpoints during mutable replay`,
          );
        }
        prepared.push({ key, meta, ctx, next });
      }
    }
    const modelTargets = this.modelTargets.get(event.type);
    if (modelTargets !== undefined) {
      for (const definition of modelTargets) {
        if (replayUndoable !== undefined && definition.undoable !== replayUndoable) continue;
        if (!this.modelAttachments.has(definition)) this.materializeModel(definition);
      }
    }
    const participantTargets = this.participantTargets.get(event.type);
    const preparedParticipants: PreparedParticipant[] = [];
    if (participantTargets !== undefined) {
      for (const attachment of participantTargets) {
        if (replayUndoable !== undefined && attachment.undoable !== replayUndoable) continue;
        const applier = attachment.appliers.get(event.constructor as Event2Class);
        if (applier === undefined) continue;
        if (!silent && this.replayMutableParticipants.has(attachment)) {
          this.freezeMutableParticipant(attachment);
        }
        if (silent && attachment.mutableReplay) {
          preparedParticipants.push(this.prepareMutableParticipantEvent(attachment, applier, event));
          continue;
        }
        const ctx = new FoldContextImpl(this, silent);
        const next = produceFor(
          attachment.getState(),
          (draft: any) => applier(draft, event, ctx),
        );
        if (ctx.pendingUndo !== undefined && next !== attachment.getState()) {
          throw new BugIndicatingError(
            `Fold of event '${event.type}' on durable participant '${attachment.id}' both mutates and undoes to a checkpoint`,
          );
        }
        sanitizePendingUndo(ctx, attachment.meta);
        preparedParticipants.push({ attachment, ctx, next });
      }
    }
    for (const p of prepared) {
      this.commit(p.key, p.meta, p.ctx, p.next);
    }
    for (const p of preparedParticipants) {
      this.commitParticipant(p.attachment, p.ctx, p.next);
    }
    if (this.restorePhase === 'new' && (event.constructor as Event2Class).durable) {
      for (const p of prepared) this.preRestoreProjectedKeys.add(p.key);
      for (const p of preparedParticipants) this.preRestoreProjectedAttachments.add(p.attachment);
    }
    if (silent) return;
    const cls = event.constructor as Event2Class;
    if (cls.durable) {
      const dehydrator = folds?.find(({ key }) => key.replayable.blobs !== undefined)?.key
        .replayable.blobs?.dehydrate;
      this.wire.appendRecord(event.serialize(), dehydrator);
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

  override dispose(): void {
    this.disposed = true;
    this.settleRestoreWaiters();
    const pending = this.lateAttachments.splice(0);
    if (pending.length > 0) {
      const error = new Error('Event dispatcher disposed while a late attach was pending');
      for (const entry of pending) entry.reject(error);
    }
    this.space()?._detachHost(this.spaceHost);
    super.dispose();
  }

  private commit(
    key: ReplayableStateKey<any>,
    meta: StateMeta,
    ctx: FoldContextImpl,
    next: any,
  ): void {
    if (ctx.pendingUndo !== undefined) {
      const targetIndex = meta.checkpoints.length - ctx.pendingUndo;
      const snapshot = meta.checkpoints[targetIndex]!;
      this.agentState.set(key, freeze(snapshot, true));
      meta.checkpoints.length = targetIndex;
      return;
    }
    const staged = this.replayMutableStates.has(key);
    if (ctx.silent && (staged || next !== this.agentState.get(key))) {
      this.replayFreshKeys.add(key);
    }
    if (staged) {
      if (!ctx.silent) this.agentState.set(key, next);
      this.replayMutableStates.set(key, next);
    } else {
      this.agentState.set(key, next);
    }
    if (ctx.pendingClear) {
      meta.checkpoints.length = 0;
    }
    if (ctx.pendingCheckpoint) {
      meta.checkpoints.push(next);
    }
  }

  private prepareMutableParticipantEvent(
    attachment: ParticipantAttachment,
    applier: ParticipantApplier,
    event: Event2<any>,
  ): PreparedParticipant {
    const ctx = new FoldContextImpl(this, true);
    if (!this.replayMutableParticipants.has(attachment)) {
      this.replayMutableParticipants.set(attachment, structuredClone(attachment.getState()));
    }
    const current = this.replayMutableParticipants.get(attachment);
    const produced = applier(current, event, ctx);
    let next = produced === undefined ? current : produced;
    if (ctx.pendingCheckpoint || ctx.pendingUndo !== undefined) {
      throw new BugIndicatingError(
        `Durable participant '${attachment.id}' cannot use checkpoints during mutable replay`,
      );
    }
    if (next !== current && typeof next === 'object' && next !== null) {
      next = structuredClone(next);
    }
    return { attachment, ctx, next };
  }

  private commitParticipant(
    attachment: ParticipantAttachment,
    ctx: FoldContextImpl,
    next: any,
  ): void {
    const meta = attachment.meta;
    if (ctx.pendingUndo !== undefined) {
      const targetIndex = meta.checkpoints.length - ctx.pendingUndo;
      const snapshot = meta.checkpoints[targetIndex]!;
      attachment.commit(freeze(snapshot, true));
      meta.checkpoints.length = targetIndex;
      return;
    }
    const staged = this.replayMutableParticipants.has(attachment);
    if (ctx.silent && (staged || next !== attachment.getState())) {
      this.replayFreshAttachments.add(attachment);
    }
    if (staged) {
      if (!ctx.silent) attachment.commit(next);
      this.replayMutableParticipants.set(attachment, next);
    } else {
      attachment.commit(next);
    }
    if (ctx.pendingClear) {
      meta.checkpoints.length = 0;
    }
    if (ctx.pendingCheckpoint) {
      meta.checkpoints.push(next);
    }
  }

  private freezeMutableParticipant(attachment: ParticipantAttachment): void {
    const staged = this.replayMutableParticipants.get(attachment);
    this.replayMutableParticipants.delete(attachment);
    attachment.commit(freeze(staged, true));
  }

  private ensureMeta(key: ReplayableStateKey<any>): StateMeta {
    let meta = this.metas.get(key);
    if (meta === undefined) {
      meta = { checkpoints: [] };
      this.metas.set(key, meta);
    }
    return meta;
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
      if (this.lateAttachmentTail !== undefined) await this.lateAttachmentTail;
      if (rerun) {
        await this.wire.flush();
        this.notifyWillReplay();
      }
      this.resetReplayState(!rerun);
      await this.replayRecords();
      this.freezeReplayedStates();
      await this.rehydrateStates();
      this.restorePhase = 'ready';
      this.settleRestoreWaiters();
      if (!this.didRunRestoreHooks) {
        await this.hooks.onDidRestore.run({});
        this.didRunRestoreHooks = true;
      }
      replayed = true;
      this.notifyDidReplay(this.participantAttachments.values(), { ok: true });
      if (rerun) {
        this.drainQueue();
      }
      await this.drainLateAttachments();
    } catch (error) {
      this.replayFreshKeys.clear();
      this.replayFreshAttachments.clear();
      this.replayMutableStates.clear();
      this.replayMutableParticipants.clear();
      this.restorePhase = 'failed';
      this.settleRestoreWaiters();
      for (const pending of this.lateAttachments.splice(0)) pending.reject(error);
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

  whenRestoreSettled(): Promise<void> {
    if (this.disposed || this.restorePhase !== 'restoring') return Promise.resolve();
    return new Promise((resolve) => {
      this.restoreWaiters.add(resolve);
    });
  }

  private settleRestoreWaiters(): void {
    for (const resolve of this.restoreWaiters) resolve();
    this.restoreWaiters.clear();
  }

  private async drainLateAttachments(): Promise<void> {
    for (const pending of this.lateAttachments.splice(0)) {
      try {
        pending.resolve(await this.attachLate(pending.participant));
      } catch (error) {
        pending.reject(error);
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

  private notifyDidReplay(attachments: Iterable<ParticipantAttachment>, outcome: ReplayOutcome): void {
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
    this.replayMutableStates.clear();
    this.replayMutableParticipants.clear();
    for (const key of this.agentState.replayableKeys()) {
      if (!initial || this.preRestoreProjectedKeys.has(key)) this.agentState.set(key, key.initial());
    }
    for (const attachment of this.participantAttachments.values()) {
      if (initial && !this.preRestoreProjectedAttachments.has(attachment)) continue;
      attachment.commit(attachment.initial);
      attachment.meta.checkpoints.length = 0;
    }
    if (!initial) {
      this.metas.clear();
      return;
    }
    for (const key of this.preRestoreProjectedKeys) this.metas.delete(key);
    this.preRestoreProjectedKeys.clear();
    this.preRestoreProjectedAttachments.clear();
  }

  private async replayRecords(): Promise<void> {
    this.replayMutableStates.clear();
    for (const key of this.agentState.replayableKeys()) {
      if (key.replayable.mutableReplay) this.replayMutableStates.set(key, this.agentState.get(key));
    }
    const chains = await this.wire.readRestoreChains();
    const resolved = new Map<WireRecord, ResolvedRecord>();
    this.replayFreshKeys.clear();
    this.replayFreshAttachments.clear();
    this.replayMutableParticipants.clear();
    this.replayPass(chains.restorable, true, resolved);
    this.replayPass(chains.journal, false, resolved);
  }

  private replayPass(
    records: readonly WireRecord[],
    undoable: boolean,
    resolved: Map<WireRecord, ResolvedRecord>,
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
      this.executeEvent(entry.event, true, undoable);
      recordIndex++;
    }
  }

  private resolveRecord(record: WireRecord): ResolvedRecord {
    const cls = this.folded.events.get(record.type);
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

  private freezeReplayedStates(): void {
    for (const key of this.replayFreshKeys) {
      if (this.replayMutableStates.has(key)) {
        this.agentState.set(key, freeze(this.replayMutableStates.get(key), true));
        this.replayMutableStates.delete(key);
      } else {
        this.agentState.set(key, freeze(this.agentState.get(key), true));
      }
    }
    this.replayFreshKeys.clear();
    for (const attachment of this.replayFreshAttachments) {
      if (this.replayMutableParticipants.has(attachment)) {
        this.freezeMutableParticipant(attachment);
      } else {
        attachment.commit(freeze(structuredClone(attachment.getState()), true));
      }
    }
    this.replayFreshAttachments.clear();
    this.replayMutableParticipants.clear();
    this.replayMutableStates.clear();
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

  private async rehydrateStates(): Promise<void> {
    const transform: PartsTransformer = (parts) =>
      this.blobService.loadParts(parts as readonly ContentPart[]) as Promise<readonly unknown[]>;
    for (const key of this.folded.states) {
      const codec = key.replayable.blobs;
      if (codec?.rehydrate === undefined) continue;
      this.agentState.set(key, Object.freeze(await codec.rehydrate(this.agentState.get(key), transform)));
    }
  }

  async flush(): Promise<void> {
    await this.wire.flush();
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IEventDispatcher,
  EventDispatcherService,
  ScopeActivation.OnScopeCreated,
  'state',
);
