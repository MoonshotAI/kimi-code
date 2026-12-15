import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IConfigService } from '#/app/config/config';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { AgentPermissionModeService } from '#/agent/permissionMode/permissionModeService';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IAgentTowerService, TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { AgentTowerService } from '#/features/tower/towerService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinatorService';
import type { WireRecord } from '#/wire/record';

import { stubConfigService } from '../../app/config/stubs';
import { stubManagedPolicyService } from '../../app/managedPolicy/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { stubFlag } from '../../app/flag/stubs';
import {
  noopLogger,
  recordingWireLog,
  registerTestAgentWire,
  registerTestEventDispatcher,
  testWireScope,
} from '../../wire/stubs';

describe('SessionPermissionModeCoordinator', () => {
  let disposables: DisposableStore;
  let sessionIx: TestInstantiationService;
  let coordinator: ISessionPermissionModeCoordinator;

  function addAgent(
    agentId: string,
    options: { profileName?: string; withTower?: boolean } = {},
  ): {
    readonly ix: TestInstantiationService;
    readonly modes: IAgentPermissionModeService;
    readonly records: WireRecord[];
  } {
    const records: WireRecord[] = [];
    const agentIx = disposables.add(new TestInstantiationService(undefined, false, sessionIx));
    registerTestAgentWire(agentIx, testWireScope('sessions/test/agents', agentId), {
      agentId,
      log: recordingWireLog(records),
      logger: noopLogger,
      telemetry: noopTelemetryService,
    });
    registerTestEventDispatcher(agentIx);
    agentIx.stub(IAgentReminderService, {
      register: () => ({ dispose: () => {} }),
      notify: () => {},
    } as unknown as IAgentReminderService);
    agentIx.stub(IAgentLoopService, {
      data: () => ({ profileName: options.profileName }),
      beforeStart: () => toDisposable(() => {}),
    } as unknown as IAgentLoopService);
    agentIx.set(IAgentPermissionModeService, new SyncDescriptor(AgentPermissionModeService));
    if (options.withTower === true) {
      agentIx.stub(IAgentToolExecutorService, {
        registerHook: () => ({ dispose: () => {} }),
      } as unknown as IAgentToolExecutorService);
      agentIx.set(IAgentToolPolicyService, { isToolActive: () => true } as unknown as IAgentToolPolicyService);
      agentIx.set(IAgentToolRegistryService, { list: () => [] } as unknown as IAgentToolRegistryService);
      agentIx.set(IAgentToolActivationService, {
        _serviceBrand: undefined,
        activate: async () => {},
        activeToolDescriptions: () => [],
      });
      agentIx.stub(IFlagService, stubFlag(false));
      agentIx.set(IAgentTowerService, new SyncDescriptor(AgentTowerService));
      agentIx.get(IAgentTowerService);
    }
    const modes = agentIx.get(IAgentPermissionModeService);
    return { ix: agentIx, modes, records };
  }

  beforeEach(() => {
    disposables = new DisposableStore();
    sessionIx = disposables.add(new TestInstantiationService());
    sessionIx.set(IConfigService, stubConfigService());
    sessionIx.set(IManagedPolicyService, stubManagedPolicyService());
    sessionIx.stub(IBootstrapService, stubBootstrap('/tmp/kimi-permission-coordinator'));
    sessionIx.stub(ITelemetryService, noopTelemetryService);
    sessionIx.stub(IFileSystemStorageService, new InMemoryStorageService());
    sessionIx.set(
      ISessionPermissionModeCoordinator,
      disposables.add(new SessionPermissionModeCoordinator()),
    );
    coordinator = sessionIx.get(ISessionPermissionModeCoordinator);
  });

  afterEach(() => disposables.dispose());

  it('broadcasts to every joined agent and persists permission.set_mode', () => {
    const main = addAgent('main', { profileName: 'agent' });
    const child = addAgent('child', { profileName: 'coder' });

    coordinator.broadcast('yolo');

    expect(main.modes.mode).toBe('yolo');
    expect(child.modes.mode).toBe('yolo');
    expect(main.records).toEqual([
      expect.objectContaining({ type: 'permission.set_mode', agentId: 'main', mode: 'yolo' }),
    ]);
    expect(child.records).toEqual([
      expect.objectContaining({ type: 'permission.set_mode', agentId: 'child', mode: 'yolo' }),
    ]);
  });

  it('broadcasts from the main agent setModeAndBroadcast but not from a subagent', () => {
    const main = addAgent('main');
    const child = addAgent('child');

    main.modes.setModeAndBroadcast('auto');
    expect(main.modes.mode).toBe('auto');
    expect(child.modes.mode).toBe('auto');

    child.modes.setModeAndBroadcast('manual');
    expect(child.modes.mode).toBe('manual');
    expect(main.modes.mode).toBe('auto');
  });

  it('skips agents whose permission mode service has been disposed', () => {
    const main = addAgent('main');
    const child = addAgent('child');

    child.ix.dispose();
    coordinator.broadcast('auto');

    expect(main.modes.mode).toBe('auto');
    expect(child.records).toEqual([]);
  });

  it('skips members matched by a pin predicate until the pin is disposed', () => {
    const main = addAgent('main');
    const worker = addAgent('worker-1', { profileName: 'pinned-worker' });
    const pin = coordinator.pin((member) => member.profileName === 'pinned-worker');

    coordinator.broadcast('yolo');
    expect(main.modes.mode).toBe('yolo');
    expect(worker.modes.mode).toBe('manual');

    pin.dispose();
    coordinator.broadcast('auto');
    expect(main.modes.mode).toBe('auto');
    expect(worker.modes.mode).toBe('auto');
  });

  it('leaves tower-worker agents pinned through the tower service registration', () => {
    const main = addAgent('main', { profileName: 'agent', withTower: true });
    const child = addAgent('child', { profileName: 'coder', withTower: true });
    const worker = addAgent('worker-1', { profileName: TOWER_WORKER_PROFILE, withTower: true });
    worker.modes.setMode('auto');

    main.modes.setModeAndBroadcast('yolo');

    expect(main.modes.mode).toBe('yolo');
    expect(child.modes.mode).toBe('yolo');
    expect(worker.modes.mode).toBe('auto');
  });
});
