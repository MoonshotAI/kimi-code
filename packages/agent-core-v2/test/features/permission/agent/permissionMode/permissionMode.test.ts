import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/features/permission/agent/permissionMode/configSection';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { PermissionModeInjection } from '#/features/permission/agent/permissionMode/injection/permissionModeInjection';
import {
  AgentPermissionModeService,
  PERMISSION_MODE_REMINDER_ENV,
} from '#/features/permission/agent/permissionMode/permissionModeService';
import { permissionModeKey } from '#/features/permission/agent/permissionMode/permissionModeOps';
import type { PermissionMode } from '#/features/permission/agent/permissionPolicy/types';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ILogService } from '#/_base/log/log';
import { ISessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinatorService';
import { registerAppendLogStore } from '../../../../persistence/appendLog';
import { stubLog } from '../../../../_base/log/stubs';
import { stubConfigService } from '../../../../app/config/stubs';
import { IEventBus } from '#/app/event/eventBus';
import { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AGENT_WIRE_RECORD_KEY, createWireMetadataRecord, type WireRecord } from '#/wire/record';

import { stubBootstrap } from '../../../../app/bootstrap/stubs';
import { stubManagedPolicyService } from '../../../managedPolicy/stubs';

import {
  registerTestAgentWire,
  registerTestEventDispatcher,
  restoreTestEventDispatcher,
  testWireScope,
} from '../../../../wire/stubs';

const SCOPE = 'wire';
const KEY = 'permission-mode-test';

let registeredInjection:
  | {
      readonly name: string;
      readonly provider: ContextInjectionProvider;
    }
  | undefined;

const injectorStub: IAgentReminderService = {
  register: (name: string, provider: ContextInjectionProvider) => {
    registeredInjection = { name, provider: provider as ContextInjectionProvider };
    return {
      dispose: () => {
        if (registeredInjection?.provider === provider) registeredInjection = undefined;
      },
    };
  },
  notify: () => {},
} as unknown as IAgentReminderService;

let disposables: DisposableStore;
let ix: TestInstantiationService;
let log: IAppendLogStore;
let dispatcher: IEventDispatcher;
let svc: IAgentPermissionModeService;
let reminderLive = false;
let bootstrapEnv: NodeJS.ProcessEnv;
let busEvents: { type: string; permission?: PermissionMode }[];

const recordingEventBus: IEventBus = {
  _serviceBrand: undefined,
  publish: (event) => {
    busEvents.push(event as { type: string; permission?: PermissionMode });
  },
  subscribe: () => ({ dispose: () => {} }),
};

function registerPermissionDependencies(services: TestInstantiationService): void {
  services.set(IConfigService, stubConfigService());
  services.set(IManagedPolicyService, stubManagedPolicyService());
  services.set(ISessionPermissionModeCoordinator, new SyncDescriptor(SessionPermissionModeCoordinator));
}

beforeEach(() => {
  registeredInjection = undefined;
  reminderLive = false;
  bootstrapEnv = {};
  busEvents = [];
  disposables = new DisposableStore();
  ix = disposables.add(new TestInstantiationService());
  ix.set(ILogService, stubLog());
  registerPermissionDependencies(ix);
  ix.stub(IFileSystemStorageService, new InMemoryStorageService());
  registerAppendLogStore(ix);
  ix.stub(IAgentReminderService, injectorStub);
  ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', bootstrapEnv));
  ix.set(IAgentStateService, new AgentStateService());
  ix.set(IAgentPermissionModeService, new SyncDescriptor(AgentPermissionModeService));
  log = ix.get(IAppendLogStore);
  registerTestAgentWire(ix, testWireScope(SCOPE, KEY), { log, eventBus: recordingEventBus });
  dispatcher = registerTestEventDispatcher(ix);
  svc = ix.get(IAgentPermissionModeService);
});

afterEach(() => disposables.dispose());

async function readRecords(): Promise<WireRecord[]> {
  await dispatcher.flush();
  const out: WireRecord[] = [];
  for await (const record of log.read<WireRecord>(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY)) {
    out.push(record);
  }
  return out;
}

async function runRegisteredInjection(): Promise<string | undefined> {
  const provider = registeredInjection?.provider;
  if (provider === undefined) throw new Error('expected permission mode injection provider');
  const content = await provider({
    injectedPositions: reminderLive ? [0] : [],
    lastInjectedAt: reminderLive ? 0 : null,
    isNewTurn: true,
  });
  if (typeof content !== 'string' && content !== undefined) {
    throw new Error('expected permission mode injection provider to return text');
  }
  if (content !== undefined) reminderLive = true;
  return content;
}

function spliceReminderOut(): void {
  reminderLive = false;
}

describe('AgentPermissionModeService (wire-backed)', () => {
  it('setMode updates mode and fires onDidChangeMode with mode/previousMode', () => {
    const changes: { mode: PermissionMode; previousMode: PermissionMode }[] = [];
    disposables.add(
      svc.onDidChangeMode((ctx) => {
        changes.push({ mode: ctx.mode, previousMode: ctx.previousMode });
      }),
    );

    expect(svc.mode).toBe('manual');

    svc.setMode('manual');
    expect(changes).toEqual([]);

    svc.setMode('auto');
    expect(svc.mode).toBe('auto');
    expect(changes).toEqual([{ mode: 'auto', previousMode: 'manual' }]);

    svc.setMode('auto');
    expect(changes).toEqual([{ mode: 'auto', previousMode: 'manual' }]);
  });

  it('dispatch persists a flat { type, mode } record (no payload key)', async () => {
    svc.setMode('auto');

    const records = await readRecords();
    expect(records).toEqual([
      {
        type: 'permission.set_mode',
        agentId: 'test-agent',
        mode: 'auto',
        time: expect.any(Number),
      },
    ]);
    expect('payload' in records[0]!).toBe(false);
  });

  it('publishes agent.status.updated with the permission slice on setMode', () => {
    svc.setMode('auto');
    svc.setMode('yolo');

    expect(busEvents).toMatchObject([
      { type: 'agent.status.updated', permission: 'auto' },
      { type: 'agent.status.updated', permission: 'yolo' },
    ]);
  });

  it('persists an explicitly configured manual mode when it matches the initial value', async () => {
    svc.setMode('manual');

    expect(await readRecords()).toEqual([
      {
        type: 'permission.set_mode',
        agentId: 'test-agent',
        mode: 'manual',
        time: expect.any(Number),
      },
    ]);
  });

  it('registers auto-mode reminder injection through the injection service', async () => {
    expect(registeredInjection?.name).toBe('permission_mode');

    expect(await runRegisteredInjection()).toBeUndefined();

    svc.setMode('auto');
    const autoReminder = await runRegisteredInjection();
    expect(autoReminder).toContain('Auto permission mode is active');
    expect(autoReminder).toContain('ExitPlanMode still waits for the user to review the plan');
    expect(autoReminder).not.toContain('approved automatically, without the user reviewing');
    expect(await runRegisteredInjection()).toBeUndefined();

    svc.setMode('manual');
    expect(await runRegisteredInjection()).toContain('Auto permission mode is no longer active');
  });

  it('re-announces auto mode after the live reminder is spliced out (compaction / undo)', async () => {
    svc.setMode('auto');
    expect(await runRegisteredInjection()).toContain('Auto permission mode is active');
    expect(await runRegisteredInjection()).toBeUndefined();

    spliceReminderOut();
    expect(await runRegisteredInjection()).toContain('Auto permission mode is active');
    expect(await runRegisteredInjection()).toBeUndefined();
  });

  it('announces nothing after compaction when the current mode carries no reminder', async () => {
    expect(await runRegisteredInjection()).toBeUndefined();

    spliceReminderOut();
    expect(await runRegisteredInjection()).toBeUndefined();
  });

  it('re-announces auto mode on a fresh instance even with a live reminder in history (restore)', async () => {
    svc.setMode('auto');

    let restoredProvider: ContextInjectionProvider | undefined;
    const states = new AgentStateService();
    const reminder = {
      register: (_name: string, provider: ContextInjectionProvider) => {
        restoredProvider = provider;
        return { dispose: () => {} };
      },
      notify: () => {},
        } as unknown as IAgentReminderService;
    disposables.add(new PermissionModeInjection(svc, reminder, states));
    if (restoredProvider === undefined) throw new Error('expected restored provider');

    const run = () =>
      restoredProvider!({
        injectedPositions: [3],
        lastInjectedAt: 3,
        isNewTurn: true,
      });

    expect(await run()).toContain('Auto permission mode is active');
    expect(await run()).toBeUndefined();
    svc.setMode('manual');
    expect(await run()).toContain('Auto permission mode is no longer active');
  });

  it('replay rebuilds mode from a persisted record on a fresh dispatcher (silent)', async () => {
    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    const log2 = ix2.get(IAppendLogStore);
    registerTestAgentWire(ix2, testWireScope(SCOPE, 'permission-mode-replay'), {
      log: log2,
    });
    const fresh = registerTestEventDispatcher(ix2);
    const freshState = ix2.get(IAgentStateService);
    freshState.contributeState(permissionModeKey);

    await restoreTestEventDispatcher(
      fresh,
      log2,
      testWireScope(SCOPE, 'permission-mode-replay'),
      [{ type: 'permission.set_mode', mode: 'auto' }],
    );

    expect(freshState.get(permissionModeKey)).toBe('auto');

    const written: WireRecord[] = [];
    for await (const record of log2.read<WireRecord>(testWireScope(SCOPE, 'permission-mode-replay'), AGENT_WIRE_RECORD_KEY)) {
      written.push(record);
    }
    expect(written[0]).toMatchObject({ type: 'metadata' });
    expect(written.slice(1)).toEqual([{ type: 'permission.set_mode', mode: 'auto' }]);
  });

  it('skips the auto-mode reminder injection when KIMI_CODE_PERMISSION_MODE_REMINDER is disabled', () => {
    registeredInjection = undefined;
    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    registerPermissionDependencies(ix2);
    ix2.stub(IAgentReminderService, injectorStub);
    ix2.stub(
      IBootstrapService,
      stubBootstrap('/tmp/kimi-home', { [PERMISSION_MODE_REMINDER_ENV]: '0' }),
    );
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IAgentPermissionModeService, new SyncDescriptor(AgentPermissionModeService));
    registerTestAgentWire(ix2, testWireScope(SCOPE, 'permission-mode-no-reminder'), {
      log: ix2.get(IAppendLogStore),
    });
    registerTestEventDispatcher(ix2);

    const svc2 = ix2.get(IAgentPermissionModeService);

    expect(registeredInjection).toBeUndefined();
    svc2.setMode('auto');
    expect(svc2.mode).toBe('auto');
    expect(registeredInjection).toBeUndefined();
  });

  it('keeps the auto-mode reminder injection when the env override enables it explicitly', () => {
    registeredInjection = undefined;
    const ix2 = disposables.add(new TestInstantiationService());
    ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
    registerAppendLogStore(ix2);
    registerPermissionDependencies(ix2);
    ix2.stub(IAgentReminderService, injectorStub);
    ix2.stub(
      IBootstrapService,
      stubBootstrap('/tmp/kimi-home', { [PERMISSION_MODE_REMINDER_ENV]: '1' }),
    );
    ix2.set(IAgentStateService, new AgentStateService());
    ix2.set(IAgentPermissionModeService, new SyncDescriptor(AgentPermissionModeService));
    registerTestAgentWire(ix2, testWireScope(SCOPE, 'permission-mode-reminder-on'), {
      log: ix2.get(IAppendLogStore),
    });
    registerTestEventDispatcher(ix2);

    ix2.get(IAgentPermissionModeService);

    expect((registeredInjection as { readonly name: string } | undefined)?.name).toBe('permission_mode');
  });

  describe('applyStartupDefault', () => {
    function createStartupAgent(options: {
      readonly configuredDefault?: PermissionMode;
      readonly managedPolicy?: IManagedPolicyService;
      readonly restored?: readonly WireRecord[];
    }): { readonly modes: IAgentPermissionModeService; readonly log: IAppendLogStore; readonly dispatcher: IEventDispatcher } {
      const ix2 = disposables.add(new TestInstantiationService());
      ix2.stub(IFileSystemStorageService, new InMemoryStorageService());
      registerAppendLogStore(ix2);
      registerPermissionDependencies(ix2);
      ix2.stub(IAgentReminderService, injectorStub);
      ix2.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', bootstrapEnv));
      ix2.stub(IConfigService, {
        get: (section: string) =>
          section === DEFAULT_PERMISSION_MODE_SECTION ? options.configuredDefault : undefined,
      } as unknown as IConfigService);
      if (options.managedPolicy !== undefined) {
        ix2.stub(IManagedPolicyService, options.managedPolicy);
      }
      ix2.set(IAgentStateService, new AgentStateService());
      ix2.set(IAgentPermissionModeService, new SyncDescriptor(AgentPermissionModeService));
      const log2 = ix2.get(IAppendLogStore);
      registerTestAgentWire(ix2, testWireScope(SCOPE, KEY), { log: log2 });
      const dispatcher2 = registerTestEventDispatcher(ix2);
      const modes = ix2.get(IAgentPermissionModeService);
      return { modes, log: log2, dispatcher: dispatcher2 };
    }

    it('applies the configured default when no mode has been persisted', async () => {
      const { modes, log: log2, dispatcher: dispatcher2 } = createStartupAgent({
        configuredDefault: 'auto',
        managedPolicy: stubManagedPolicyService(),
      });

      modes.applyStartupDefault();

      expect(modes.mode).toBe('auto');
      await dispatcher2.flush();
      const written: WireRecord[] = [];
      for await (const record of log2.read<WireRecord>(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY)) {
        written.push(record);
      }
      expect(written).toEqual([
        expect.objectContaining({ type: 'permission.set_mode', mode: 'auto' }),
      ]);
    });

    it('keeps the restored mode instead of overwriting it with the configured default', async () => {
      const scope = testWireScope(SCOPE, KEY);
      const { modes, log: log2, dispatcher: dispatcher2 } = createStartupAgent({
        configuredDefault: 'auto',
        managedPolicy: stubManagedPolicyService(),
      });
      await restoreTestEventDispatcher(dispatcher2, log2, scope, [
        createWireMetadataRecord(1),
        { type: 'permission.set_mode', agentId: 'test-agent', mode: 'manual', time: 2 },
      ]);

      modes.applyStartupDefault();

      expect(modes.mode).toBe('manual');
      await dispatcher2.flush();
      const written: WireRecord[] = [];
      for await (const record of log2.read<WireRecord>(scope, AGENT_WIRE_RECORD_KEY)) {
        written.push(record);
      }
      expect(written.filter((record) => record.type === 'permission.set_mode')).toHaveLength(1);
    });

    it('aligns a blocked configured default with managed policy', () => {
      const { modes } = createStartupAgent({
        configuredDefault: 'yolo',
        managedPolicy: stubManagedPolicyService({
          managedConfig: { [DEFAULT_PERMISSION_MODE_SECTION]: 'manual' },
        }),
      });

      modes.applyStartupDefault();

      expect(modes.mode).toBe('manual');
    });
  });
});
