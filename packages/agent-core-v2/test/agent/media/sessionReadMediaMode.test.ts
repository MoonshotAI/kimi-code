import { describe, expect, it } from 'vitest';

import { Event } from '#/_base/event';
import type { LiveRef } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { SessionReadMediaModeService } from '#/agent/media/sessionReadMediaModeService';
import { AgentStateService } from '#/agent/state/agentStateService';
import { toolSelectKey, type ToolSelectTool } from '#/agent/toolSelect/toolSelectOps';
import { LifecycleScope } from '#/app/scopes';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';

import { stubFlag } from '../../app/flag/stubs';

function tool(name: string): ToolSelectTool {
  return { name, description: '', parameters: {}, source: 'builtin', origin: 'initial' };
}

function lifecycleRef(states?: AgentStateService): LiveRef<IAgentLifecycleService> {
  const handle: IAgentScopeHandle | undefined =
    states === undefined
      ? undefined
      : ({
          id: MAIN_AGENT_ID,
          kind: LifecycleScope.Agent,
          accessor: { get: () => states },
          dispose: async () => {},
        } as unknown as IAgentScopeHandle);
  const lifecycle = {
    handleOf: (id: string) => (id === MAIN_AGENT_ID ? handle : undefined),
  } as unknown as IAgentLifecycleService;
  return {
    get current() {
      return lifecycle;
    },
    onDidChange: Event.None as Event<void>,
  };
}

describe('SessionReadMediaModeService', () => {
  it('follows the flag before main freezes initial tools', () => {
    let enabled = false;
    const states = new AgentStateService();
    const mode = new SessionReadMediaModeService(stubFlag(() => enabled), lifecycleRef(states));

    expect(mode.merged).toBe(false);
    enabled = true;
    expect(mode.merged).toBe(true);

    states.contributeState(toolSelectKey);
    enabled = false;
    expect(mode.merged).toBe(false);
  });

  it('works without a registered lifecycle service', () => {
    const mode = new SessionReadMediaModeService(stubFlag(true), {
      current: undefined,
      onDidChange: Event.None as Event<void>,
    });
    expect(mode.merged).toBe(true);
  });

  it('pins split mode for a legacy session even when the flag is on', () => {
    let enabled = true;
    const states = new AgentStateService();
    states.contributeState(toolSelectKey);
    states.set(toolSelectKey, {
      initial: [tool('Read'), tool('ReadMediaFile')],
      current: [],
      changes: [],
    });
    const mode = new SessionReadMediaModeService(stubFlag(() => enabled), lifecycleRef(states));

    expect(mode.merged).toBe(false);
    enabled = false;
    expect(mode.merged).toBe(false);
    enabled = true;
    expect(mode.merged).toBe(false);
  });

  it('pins merged mode once initial tools omit ReadMediaFile even when the flag is off', () => {
    let enabled = false;
    const states = new AgentStateService();
    states.contributeState(toolSelectKey);
    const ref = lifecycleRef(states);
    const mode = new SessionReadMediaModeService(stubFlag(() => enabled), ref);

    enabled = true;
    states.set(toolSelectKey, { initial: [tool('Read'), tool('Bash')], current: [], changes: [] });
    expect(mode.merged).toBe(true);

    enabled = false;
    expect(mode.merged).toBe(true);
  });
});
