import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { AsyncEmitter, type Event } from '#/_base/event';
import { LifecycleScope } from '#/app/scopes';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionStateService } from '#/session/state/sessionState';
import { defineState } from '#/state/state';

import { ISessionToolPolicy, type SessionToolPolicyChangedEvent } from './sessionToolPolicy';

interface SessionToolPolicyState {
  readonly disabledTools: readonly string[];
  readonly allowedTools: readonly string[];
}

export const sessionToolPolicyStateKey = defineState<SessionToolPolicyState>(
  'sessionToolPolicy.state',
  () => ({
    disabledTools: [],
    allowedTools: [],
  }),
);

const STATE_KEY = 'state.json';

export class SessionToolPolicyService extends Disposable implements ISessionToolPolicy {
  declare readonly _serviceBrand: undefined;
  readonly ready: Promise<void>;
  readonly onDidChange: Event<SessionToolPolicyChangedEvent>;

  private readonly changeEmitter = this._register(
    new AsyncEmitter<SessionToolPolicyChangedEvent>(),
  );
  private readonly scope: string;
  private updateQueue: Promise<void> = Promise.resolve();

  constructor(
    @ISessionStateService private readonly states: ISessionStateService,
    @ISessionContext sessionContext: ISessionContext,
    @IAtomicDocumentStore private readonly store: IAtomicDocumentStore,
  ) {
    super();
    this.states.contributeState(sessionToolPolicyStateKey);
    this.scope = sessionContext.scope('tool-policy');
    this.onDidChange = this.changeEmitter.event;
    this.ready = this.load();
  }

  private get state(): SessionToolPolicyState {
    return this.states.get(sessionToolPolicyStateKey);
  }

  private set state(value: SessionToolPolicyState) {
    this.states.set(sessionToolPolicyStateKey, value);
  }

  disabledTools(): readonly string[] {
    return this.state.disabledTools;
  }

  allowedTools(): readonly string[] {
    return this.state.allowedTools;
  }

  setDisabledTools(names: readonly string[]): Promise<void> {
    const run = this.updateQueue.then(() => this.replace(names));
    this.updateQueue = run.catch(() => {});
    return run;
  }

  setAllowedTools(names: readonly string[]): Promise<void> {
    const run = this.updateQueue.then(() => this.replaceAllowed(names));
    this.updateQueue = run.catch(() => {});
    return run;
  }

  private async load(): Promise<void> {
    const stored = await this.store.get<SessionToolPolicyState>(this.scope, STATE_KEY);
    if (stored !== undefined) {
      this.state = {
        disabledTools: [...new Set(stored.disabledTools)],
        allowedTools: Array.isArray(stored.allowedTools) ? [...new Set(stored.allowedTools)] : [],
      };
    }
  }

  private async replace(names: readonly string[]): Promise<void> {
    await this.ready;
    const disabledTools = [...new Set(names)];
    if (
      disabledTools.length === this.state.disabledTools.length &&
      disabledTools.every((name, index) => name === this.state.disabledTools[index])
    ) {
      return;
    }
    const nextState = { ...this.state, disabledTools };
    await this.store.set(this.scope, STATE_KEY, nextState);
    this.state = nextState;
    await this.changeEmitter.fireAsync({}, new AbortController().signal);
  }

  private async replaceAllowed(names: readonly string[]): Promise<void> {
    await this.ready;
    const allowedTools = [...new Set(names)];
    if (
      allowedTools.length === this.state.allowedTools.length &&
      allowedTools.every((name, index) => name === this.state.allowedTools[index])
    ) {
      return;
    }
    const nextState = { ...this.state, allowedTools };
    await this.store.set(this.scope, STATE_KEY, nextState);
    this.state = nextState;
    await this.changeEmitter.fireAsync({}, new AbortController().signal);
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionToolPolicy,
  SessionToolPolicyService,
  ScopeActivation.OnScopeCreated,
  'sessionToolPolicy',
);
