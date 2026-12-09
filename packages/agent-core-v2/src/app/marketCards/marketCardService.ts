import { Error2, ErrorCodes } from '#/errors';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { abortable } from '#/_base/utils/abort';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventService } from '#/app/event/event';
import { ProjectDeleted, ProjectUpdated } from '#/app/project/projectEvents';
import { IProjectService } from '#/app/project/project';
import { LifecycleScope } from '#/app/scopes';
import { IHostClock } from '#/os/interface/hostClock';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { FileMarketCardStore, MarketCardBusyError, MarketCardConflictError, MarketCardDirectoryUnavailableError, type MarketCardAdmission, type MarketPublicationGuard, type MarketCardTransaction } from './fileMarketCardStore';
import type {
  CreateMarketCardInput, MarketArtifact, MarketArtifactKind, MarketCardRun, MarketCardView, MarketRunAccepted,
  MarketRunCompletion, MarketSecurityBinding, MarketSourceResponse,
} from './marketCard';
import { marketQueryDate, serializeMarketTable, validateMarketQuote } from './marketCardData';
import { marketDataErrorMessage, MarketDataError, MarketSourceError } from './kimiDatasource';
import { inputSchema } from './marketCardStorageSchema';

export interface MarketDataSource {
  resolveSecurity(workspaceId: string, input: CreateMarketCardInput, signal: AbortSignal): Promise<MarketSecurityBinding>;
  query(workspaceId: string, binding: MarketSecurityBinding, requestedDate: string, outputDir: string, signal: AbortSignal): Promise<MarketSourceResponse>;
}
export const IMarketDataSource: ServiceIdentifier<MarketDataSource> = createDecorator('marketDataSource');

export interface IMarketCardService {
  list(workspaceId: string): Promise<MarketCardView[]>;
  get(workspaceId: string, cardId: string): Promise<MarketCardView>;
  create(workspaceId: string, input: CreateMarketCardInput, signal?: AbortSignal): Promise<MarketRunAccepted>;
  refresh(workspaceId: string, cardId: string, input: { idempotencyKey: string }, signal?: AbortSignal): Promise<MarketRunAccepted>;
  getRun(workspaceId: string, cardId: string, runId: string): Promise<MarketCardRun>;
  readArtifact(workspaceId: string, cardId: string, runId: string, kind: MarketArtifactKind): Promise<MarketArtifact>;
}
export const IMarketCardService: ServiceIdentifier<IMarketCardService> = createDecorator('marketCardService');

export class MarketTrustError extends Error {}

function result(run: MarketCardRun, binding: MarketSecurityBinding, source: MarketSourceResponse, finishedAt: string): MarketRunCompletion {
  const validation = validateMarketQuote(binding, run.requestedDate, source.candidates);
  const evidence = {
    raw: { fileName: 'raw.csv', mimeType: 'text/csv', bytes: source.rawCsv },
    response: { fileName: 'response.txt', mimeType: 'text/plain', bytes: Buffer.from(source.responseText) },
  };
  const metadata = {
    runId: run.runId, finishedAt, queryParameters: { ...run.queryParameters, ...source.queryParameters },
    pluginToolCallId: source.pluginToolCallId, providerRequestId: source.providerRequestId,
  };
  if (validation.kind === 'invalid') return { ...metadata, state: 'invalid', error: validation.reason, artifacts: evidence };
  if (validation.kind === 'empty') return { ...metadata, state: 'empty', artifacts: evidence };
  return {
    ...metadata, state: 'success', quote: validation.quote,
    artifacts: { ...evidence, table: { fileName: 'table.csv', mimeType: 'text/csv', bytes: serializeMarketTable(validation.quote) } },
  };
}

export class MarketCardService implements IMarketCardService {
  private readonly store: FileMarketCardStore;
  private readonly shutdown = new AbortController();
  private readonly admissions = new Map<string, Promise<MarketRunAccepted>>();
  private readonly running = new Set<Promise<void>>();
  private readonly creating = new Map<string, { request: string; accepted: Promise<MarketRunAccepted> }>();

  constructor(
    @IProjectService private readonly projects: IProjectService,
    @IEventService private readonly events: IEventService,
    @IProjectTrustStore private readonly trusts: IProjectTrustStore,
    @IBootstrapService bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
    @IHostClock private readonly clock: IHostClock,
    @IInstantiationService private readonly instantiation: IInstantiationService,
  ) {
    this.store = new FileMarketCardStore(projects, join(bootstrap.homeDir, 'market-card-locks'), clock);
  }

  async list(workspaceId: string) {
    const cards = await this.store.list(workspaceId);
    const recovered: MarketCardView[] = [];
    for (const card of cards) {
      try {
        recovered.push(await this.recover(card));
      } catch (error) {
        recovered.push({ workspaceId, cardId: card.cardId, identity: card.identity, integrityError: String(error) });
      }
    }
    return recovered;
  }

  async get(workspaceId: string, cardId: string) {
    return this.recover(await this.store.get(workspaceId, cardId));
  }

  private async recover(card: MarketCardView) {
    if (card.lastAttempt?.state !== 'running') return card;
    try {
      return await this.store.withLock(card.workspaceId, card.cardId, async (tx) => {
        await this.interruptOrphan(tx);
        return tx.view;
      });
    } catch (error) {
      if (error instanceof MarketCardBusyError) return this.store.get(card.workspaceId, card.cardId);
      throw error;
    }
  }

  private async interruptOrphan(tx: MarketCardTransaction) {
    const run = tx.view.lastAttempt;
    if (run?.state !== 'running') return false;
    await tx.finish({
      runId: run.runId, finishedAt: this.clock.now().toISOString(), queryParameters: run.queryParameters,
      state: 'interrupted', error: 'Previous market query was interrupted',
    });
    return true;
  }

  async getRun(workspaceId: string, cardId: string, runId: string) {
    const run = await this.store.getRun(workspaceId, cardId, runId);
    if (run.state !== 'running') return run;
    await this.get(workspaceId, cardId);
    return this.store.getRun(workspaceId, cardId, runId);
  }

  readArtifact(workspaceId: string, cardId: string, runId: string, kind: MarketArtifactKind) {
    return this.store.readArtifact(workspaceId, cardId, runId, kind);
  }

  private async authorized<T>(workspaceId: string, signal: AbortSignal, operation: (signal: AbortSignal, verify: () => Promise<void>) => Promise<T>) {
    signal.throwIfAborted();
    const project = await this.projects.get(workspaceId);
    if (!project) throw new Error2(ErrorCodes.WORKSPACE_NOT_FOUND, 'Workspace not found');
    let current = project;
    let trust = this.trusts.forProject(project);
    const revoked = new AbortController();
    const active = AbortSignal.any([signal, revoked.signal]);
    const revoke = () => revoked.abort(new MarketTrustError('Workspace trust revoked'));
    const listen = () => trust.onDidChange(() => {
      if (!trust.isTrusted()) revoke();
    });
    let subscription = listen();
    let permission = trust.get();
    const changes = this.events.subscribe((event) => {
      if (event instanceof ProjectDeleted && event.payload.workspaceId === workspaceId) revoke();
      if (!(event instanceof ProjectUpdated) || event.payload.workspace.id !== workspaceId) return;
      const updated = event.payload.workspace;
      if (updated.root === current.root) return;
      current = updated;
      subscription.dispose();
      trust = this.trusts.forProject(updated);
      subscription = listen();
      permission = trust.get();
      void permission.then((allowed) => { if (!allowed) revoke(); }, revoke);
    });
    const verify = async () => {
      active.throwIfAborted();
      const latest = await this.projects.get(workspaceId);
      if (!latest || !await abortable(this.trusts.forProject(latest).get(), active) ||
          !await abortable(permission, active) || !trust.isTrusted()) throw new MarketTrustError('Workspace trust revoked');
      active.throwIfAborted();
    };
    try {
      if (!await abortable(permission, active)) throw new MarketTrustError('Workspace is not trusted');
      active.throwIfAborted();
      return await operation(active, verify);
    } finally {
      changes.dispose();
      subscription.dispose();
    }
  }

  private request(workspaceId: string, signal: AbortSignal, operation: (guard: MarketPublicationGuard) => Promise<MarketRunAccepted>) {
    return this.authorized(workspaceId, signal, async (active, verify) => {
      const accepted = await abortable(operation({ signal: active, verify }), active);
      await abortable(verify(), active);
      active.throwIfAborted();
      return accepted;
    });
  }

  private get source() {
    return this.instantiation.invokeFunction((accessor) => accessor.get(IMarketDataSource));
  }

  async create(workspaceId: string, request: CreateMarketCardInput, signal?: AbortSignal) {
    this.shutdown.signal.throwIfAborted();
    signal?.throwIfAborted();
    const input = inputSchema.parse(request);
    const deadline = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]);
    try {
      return await this.request(workspaceId, deadline, (guard) => this.createCard(workspaceId, input, guard));
    } catch (error) {
      if (error instanceof MarketCardDirectoryUnavailableError) throw new MarketDataError(error.message, { cause: error });
      throw error;
    }
  }

  private async createCard(workspaceId: string, input: CreateMarketCardInput, guard: MarketPublicationGuard) {
    const key = JSON.stringify([workspaceId, input.idempotencyKey]);
    const serialized = JSON.stringify(input);
    const existing = this.creating.get(key);
    if (existing) {
      if (existing.request !== serialized) throw new MarketCardConflictError('Market card creation key conflict');
      return existing.accepted;
    }
    const accepted = this.bindCard(workspaceId, input, guard).finally(() => this.creating.delete(key));
    this.creating.set(key, { request: serialized, accepted });
    return accepted;
  }

  private async bindCard(workspaceId: string, input: CreateMarketCardInput, guard: MarketPublicationGuard) {
    const card = (await this.store.list(workspaceId, { requireAllRoots: true })).find((item) => item.identity?.creationKey === input.idempotencyKey);
    guard.signal.throwIfAborted();
    const binding = card?.identity?.binding ??
      await abortable(this.source.resolveSecurity(workspaceId, input, guard.signal), guard.signal);
    await guard.verify();
    const created = await this.store.create(workspaceId, input, binding, guard);
    await guard.verify();
    return this.schedule(workspaceId, created.cardId, input.idempotencyKey, guard, input.requestedDate);
  }

  async refresh(workspaceId: string, cardId: string, input: { idempotencyKey: string }, signal?: AbortSignal) {
    const key = input.idempotencyKey.trim();
    if (!key) throw new Error('Missing market refresh idempotency key');
    const active = signal ? AbortSignal.any([this.shutdown.signal, signal]) : this.shutdown.signal;
    return this.request(workspaceId, active, (guard) => this.schedule(workspaceId, cardId, key, guard));
  }

  private async schedule(workspaceId: string, cardId: string, key: string, guard: MarketPublicationGuard, date?: string): Promise<MarketRunAccepted> {
    this.shutdown.signal.throwIfAborted();
    const slot = JSON.stringify([workspaceId, cardId]);
    const previous = this.admissions.get(slot);
    const accepted = (previous ?? Promise.resolve()).catch(() => undefined).then(() =>
      this.store.withAdmission(workspaceId, cardId, async (admission) => {
        guard.signal.throwIfAborted();
        const history = await admission.find(key);
        guard.signal.throwIfAborted();
        if (history && history.state !== 'running')
          return { runId: history.runId, card: await this.store.get(workspaceId, cardId) };
        try {
          return await new Promise<MarketRunAccepted>((resolve, reject) => {
            let acceptedRun: string | undefined;
            const background = this.run(workspaceId, cardId, key, date, admission, (value) => {
              acceptedRun = value.runId;
              resolve(value);
            }).catch((error: unknown) => {
              if (acceptedRun) this.log.error('Accepted market run could not finish', { runId: acceptedRun });
              else reject(error instanceof Error ? error : new Error('Market request could not be accepted'));
            })
              .finally(() => this.running.delete(background));
            this.running.add(background);
          });
        } catch (error) {
          if (!(error instanceof MarketCardBusyError)) throw error;
          const joined = await admission.joinActive(key);
          if (!joined) throw error;
          return { runId: joined.runId, card: await this.store.get(workspaceId, cardId) };
        }
      }, guard)
    );
    this.admissions.set(slot, accepted);
    try {
      return await accepted;
    } finally {
      if (this.admissions.get(slot) === accepted) this.admissions.delete(slot);
    }
  }

  private async run(workspaceId: string, cardId: string, key: string, date: string | undefined, admission: MarketCardAdmission, accept: (value: MarketRunAccepted) => void) {
    const deadline = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(120_000)]);
    let recovered: boolean;
    do {
      deadline.throwIfAborted();
      recovered = await this.store.withLock(workspaceId, cardId, async (tx) => {
        if (await this.interruptOrphan(tx)) return true;
        const history = await tx.getRunByIdempotencyKey(key);
        if (history) {
          accept({ runId: history.runId, card: tx.view });
          return false;
        }
        const { identity, integrityError } = tx.view;
        if (!identity || integrityError) throw new Error(integrityError ?? 'Missing market card identity');
        const now = this.clock.now();
        deadline.throwIfAborted();
        const requestedDate = date ?? marketQueryDate(now, identity.binding.marketTimezone);
        const { securityCode, adjustment } = identity.binding;
        const { run, outputDir } = await tx.start({
          runId: randomUUID(), requestedDate,
          startedAt: now.toISOString(), state: 'running', queryParameters: { securityCode, adjustment, requestedDate }, idempotencyKey: key,
        }, admission);
        accept({ runId: run.runId, card: tx.view });
        const signal = AbortSignal.any([deadline, tx.signal]);
        let publishing = false;
        try {
          await this.authorized(workspaceId, signal, async (active, verify) => {
            const source = await abortable(this.source.query(workspaceId, identity.binding, run.requestedDate, outputDir, active), active);
            await verify();
            const completion = result(run, identity.binding, source, this.clock.now().toISOString());
            publishing = true;
            await tx.finish(completion, { signal: active, verify });
          });
        } catch (error) {
          tx.signal.throwIfAborted();
          const denied = error instanceof MarketTrustError;
          const persistenceFailure = publishing && !signal.aborted && !denied;
          if (publishing) {
            const persisted = await this.store.getRun(workspaceId, cardId, run.runId);
            if (persisted.state !== 'running') {
              this.log.warn('Market result is visible after a publication failure', { runId: run.runId });
              return false;
            }
            if (persistenceFailure) this.log.error('Market result could not be saved', { runId: run.runId });
          }
          let message = denied ? error.message : marketDataErrorMessage(error) ?? 'Market query failed';
          if (persistenceFailure) message = 'Market result could not be saved';
          if (deadline.aborted) message = this.shutdown.signal.aborted ? 'Market service stopped' : 'Market query timed out';
          const completion: MarketRunCompletion = {
            runId: run.runId, finishedAt: this.clock.now().toISOString(), queryParameters: run.queryParameters,
            ...(error instanceof MarketSourceError ? {
              pluginToolCallId: error.evidence.pluginToolCallId, providerRequestId: error.evidence.providerRequestId,
              artifacts: { response: { fileName: 'response.txt', mimeType: 'text/plain', bytes: Buffer.from(error.evidence.responseText) } },
            } : {}),
            state: this.shutdown.signal.aborted ? 'interrupted' : 'error', error: message,
          };
          await tx.finish(completion);
        }
        return false;
      });
    } while (recovered);
  }

  async dispose() {
    this.shutdown.abort(new Error('Market service stopped'));
    await abortable(Promise.allSettled([
      ...this.running,
      ...this.admissions.values(),
      ...Array.from(this.creating.values(), (creation) => creation.accepted),
    ]), AbortSignal.timeout(10_000));
  }
}

registerScopedService(LifecycleScope.App, IMarketCardService, MarketCardService, ScopeActivation.OnDemand, 'marketCards');
