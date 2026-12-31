import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  IAgentLifecycleService,
  IAgentMcpService,
  IAgentProfileService,
  IAgentToolRegistryService,
  IManagedPolicyOptions,
  IManagedPolicyService,
  IManagedPolicyTrustChecker,
  ISessionManager,
  ISessionMcpHandle,
  createPosixTrustChecker,
} from '@moonshot-ai/agent-core-v2';
import { startServer } from '@moonshot-ai/kap-server';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_BROWSER_POLICY_SNAPSHOT,
  resolveBrowserPolicySnapshot,
  type BrowserPolicySnapshot,
} from '../../../src/shared/browser-policy';
import { browserAgentControl } from '../../../src/main/browser/browser-agent-control';
import { createDesktopBrowserHost } from '../../../src/main/browser/browser-host';
import { HostBrowserFeature } from '../../../src/engine/browser/browser-feature';
import { IHostBrowser } from '../../../src/engine/browser/browser-host-contract';
import {
  BROWSER_POLICY_AGENT_ONLY_MESSAGE,
  BROWSER_POLICY_DISABLED_MESSAGE,
  assertBrowserTabAllowed,
  assertManualBrowserAllowed,
  getBrowserPolicy,
  isBrowserAgentHardDisabled,
  onDidChangeBrowserPolicy,
  wireBrowserPolicy,
} from '../../../src/main/browser/browser-policy';
import { wireBrowserPolicyEnforcement } from '../../../src/main/browser/browser-policy-enforcement';

const mocks = vi.hoisted(() => ({
  userDataDir: '',
  closeBrowser: vi.fn(),
  isAgentBrowserTab: vi.fn((id: string) => id.startsWith('agent-')),
  listBrowserStates: vi.fn(() => [
    { browserId: 'manual-1', state: {}, generation: 1 },
    { browserId: 'agent-1', state: {}, generation: 1 },
  ]),
  observeBrowserControls: vi.fn(() => () => {}),
  sendToRenderer: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userDataDir },
}));
vi.mock('../../../src/main/browser/browser-automation', () => ({
  isAgentLocalFileAddress: () => false,
  runBrowserAutomation: vi.fn(),
}));
vi.mock('../../../src/main/browser/browser-view', () => ({
  closeBrowser: mocks.closeBrowser,
  isAgentBrowserTab: mocks.isAgentBrowserTab,
  listBrowserStates: mocks.listBrowserStates,
}));
vi.mock('../../../src/main/browser/browser-control', () => ({
  observeBrowserControls: mocks.observeBrowserControls,
  observeBrowserMainTurn: vi.fn(),
  restoreBrowserSubagentRuns: vi.fn(),
  revokeBrowserSubagentRun: vi.fn(),
}));
vi.mock('../../../src/main/window/window-registry', () => ({
  sendToRenderer: mocks.sendToRenderer,
}));

afterEach(() => {
  vi.restoreAllMocks();
  mocks.closeBrowser.mockClear();
  mocks.sendToRenderer.mockClear();
});

describe('resolveBrowserPolicySnapshot', () => {
  it('defaults to enabled and respects stored UI preferences', () => {
    expect(resolveBrowserPolicySnapshot({ userAgentControl: true, userSubagentControl: false }))
      .toEqual(DEFAULT_BROWSER_POLICY_SNAPSHOT);
    expect(resolveBrowserPolicySnapshot({ userAgentControl: false, userSubagentControl: true }))
      .toMatchObject({ mode: 'enabled', agentControl: false, subagentControl: true, managed: false });
  });

  it('lets user config.toml override UI preferences without pinning the switch', () => {
    const snapshot = resolveBrowserPolicySnapshot({
      userAgentControl: true,
      userSubagentControl: false,
      config: { agentControl: false },
    });
    expect(snapshot.agentControl).toBe(false);
    expect(snapshot.pinnedAgentControl).toBe(false);
    expect(snapshot.managed).toBe(false);
  });

  it('pins agent_control and subagent_control from managed config above user config', () => {
    const snapshot = resolveBrowserPolicySnapshot({
      userAgentControl: true,
      userSubagentControl: true,
      config: { agentControl: true, subagentControl: true },
      managed: { agentControl: false },
    });
    expect(snapshot).toMatchObject({
      mode: 'enabled',
      agentControl: false,
      subagentControl: true,
      managed: true,
      pinnedAgentControl: true,
      pinnedSubagentControl: true,
    });
  });

  it('does not pin subagentControl when only the user turns off agentControl', () => {
    const snapshot = resolveBrowserPolicySnapshot({
      userAgentControl: false,
      userSubagentControl: false,
    });
    expect(snapshot).toMatchObject({
      mode: 'enabled',
      managed: false,
      pinnedAgentControl: false,
      pinnedSubagentControl: false,
    });
  });

  it('keeps agent control available under agent_only while locking manual mode', () => {
    const snapshot = resolveBrowserPolicySnapshot({
      userAgentControl: true,
      userSubagentControl: false,
      config: { mode: 'agent_only' },
      managed: { mode: 'agent_only' },
    });
    expect(snapshot).toMatchObject({
      mode: 'agent_only',
      agentControl: true,
      managed: true,
      pinnedMode: true,
      pinnedAgentControl: false,
    });
  });

  it.each([
    { config: { mode: 'enabled' as const }, cloud: { mode: 'disabled' as const, reason: 'org' } },
    { config: { mode: 'disabled' as const }, cloud: { mode: 'enabled' as const } },
    { config: { mode: 'agent_only' as const }, cloud: { mode: 'disabled' as const } },
  ])('resolves to disabled under %#', ({ config, cloud }) => {
    const snapshot = resolveBrowserPolicySnapshot({
      userAgentControl: true,
      userSubagentControl: true,
      config,
      managed: config,
      cloud,
    });
    expect(snapshot).toMatchObject({
      mode: 'disabled',
      agentControl: false,
      subagentControl: false,
      managed: true,
      pinnedMode: true,
      pinnedAgentControl: true,
      pinnedSubagentControl: true,
    });
  });
});

describe('desktop browser policy wiring', () => {
  async function startRig(options: {
    userConfig?: string;
    managedConfig?: string;
  }) {
    vi.stubEnv('KIMI_CODE_PERSISTENCE_MINIDB_READMODEL', 'false');
    const root = await mkdtemp(join(tmpdir(), 'desktop-browser-policy-'));
    mocks.userDataDir = root;
    const home = join(root, 'home');
    const managedDir = join(root, 'managed');
    await mkdir(home, { recursive: true });
    await mkdir(managedDir, { recursive: true });
    if (options.userConfig !== undefined) {
      await writeFile(join(home, 'config.toml'), options.userConfig);
    }
    if (options.managedConfig !== undefined) {
      await writeFile(join(managedDir, 'config.toml'), options.managedConfig, { mode: 0o644 });
    }
    const host = createDesktopBrowserHost(browserAgentControl);
    const server = await startServer({
      hostIdentity: { productName: 'test-host', platform: 'kimi_code_desktop', version: '0.0.0' },
      homeDir: home,
      port: 0,
      logLevel: 'silent',
      env: { ...process.env },
      seeds: [
        [IHostBrowser, host],
        [IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir }],
        [
          IManagedPolicyTrustChecker,
          {
            _serviceBrand: undefined,
            checkPaths: (paths: readonly string[]) => createPosixTrustChecker(process.getuid?.() ?? 0).checkPaths(paths),
          },
        ],
      ],
      features: [HostBrowserFeature],
    });
    const policy = wireBrowserPolicy(server.core);
    const enforcement = wireBrowserPolicyEnforcement();
    const sessions = server.core.accessor.get(ISessionManager);
    const session = await sessions.create({ workDir: root });
    await session.accessor.get(ISessionMcpHandle).ready;
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const agent = lifecycle.handleOf('main')!;
    vi.spyOn(agent.accessor.get(IAgentProfileService), 'getModelCapabilities').mockReturnValue({
      image_in: true, video_in: false, audio_in: false, thinking: false, tool_use: true,
      max_context_tokens: 128000, dynamically_loaded_tools: true,
    });
    await agent.accessor.get(IAgentMcpService).waitForInitialLoad();
    return {
      root,
      host,
      managedDir,
      managed: server.core.accessor.get(IManagedPolicyService),
      sessionId: session.id,
      hasTool: () => agent.accessor.get(IAgentToolRegistryService).resolve('mcp__desktop_browser__run') !== undefined,
      async dispose() {
        enforcement.dispose();
        policy.dispose();
        await server.close();
        host.dispose();
        await removeDirectory(root);
      },
    };
  }

  it('enforces agent_only: manual tabs and navigation are blocked while the agent tool stays available', async () => {
    const rig = await startRig({
      userConfig: '[browser]\nmode = "enabled"\n',
      managedConfig: '[browser]\nmode = "agent_only"\n',
    });
    try {
      expect(getBrowserPolicy().mode).toBe('agent_only');
      expect(getBrowserPolicy().managed).toBe(true);
      expect(rig.hasTool()).toBe(true);
      expect(isBrowserAgentHardDisabled()).toBe(false);
      expect(() => assertManualBrowserAllowed()).toThrow(BROWSER_POLICY_AGENT_ONLY_MESSAGE);
      expect(() => assertBrowserTabAllowed(false)).toThrow(BROWSER_POLICY_AGENT_ONLY_MESSAGE);
      expect(() => assertBrowserTabAllowed(true)).not.toThrow();
      expect(mocks.closeBrowser).toHaveBeenCalledWith('manual-1');
      expect(mocks.closeBrowser).not.toHaveBeenCalledWith('agent-1');
    } finally {
      await rig.dispose();
    }
  });

  it('enforces disabled: blocks kept sessions, closes all views, and tightens on managed reload', async () => {
    const rig = await startRig({
      userConfig: '[browser]\nmode = "enabled"\nagent_control = true\n',
      managedConfig: '[browser]\nmode = "enabled"\n',
    });
    try {
      expect(rig.hasTool()).toBe(true);
      rig.host.keepSession(rig.sessionId);
      expect(rig.host.allows(rig.sessionId)).toBe(true);
      mocks.closeBrowser.mockClear();

      const events: BrowserPolicySnapshot[] = [];
      const sub = onDidChangeBrowserPolicy((next) => { events.push(next); });
      await writeFile(
        join(rig.managedDir, 'config.toml'),
        '[browser]\nmode = "disabled"\n',
        { mode: 0o644 },
      );
      await rig.managed.reload();
      await vi.waitFor(() => expect(getBrowserPolicy().mode).toBe('disabled'));
      sub.dispose();

      expect(isBrowserAgentHardDisabled()).toBe(true);
      expect(rig.host.allows(rig.sessionId)).toBe(false);
      expect(rig.hasTool()).toBe(false);
      expect(rig.host.messages.disabledReminder).toContain('managed policy');
      expect(() => assertBrowserTabAllowed(true)).toThrow(BROWSER_POLICY_DISABLED_MESSAGE);
      expect(() => assertManualBrowserAllowed()).toThrow(BROWSER_POLICY_DISABLED_MESSAGE);
      expect(mocks.closeBrowser).toHaveBeenCalledWith('manual-1');
      expect(mocks.closeBrowser).toHaveBeenCalledWith('agent-1');
      expect(events.at(-1)?.mode).toBe('disabled');
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(
        'kimi:browser-policy-changed',
        expect.objectContaining({ mode: 'disabled', managed: true }),
      );
    } finally {
      await rig.dispose();
    }
  });

  it('pins managed agent_control = false above user config and blocks kept sessions', async () => {
    const rig = await startRig({
      userConfig: '[browser]\nagent_control = true\n',
      managedConfig: '[browser]\nagent_control = false\n',
    });
    try {
      const policy = getBrowserPolicy();
      expect(policy.mode).toBe('enabled');
      expect(policy.agentControl).toBe(false);
      expect(policy.pinnedAgentControl).toBe(true);
      expect(policy.managed).toBe(true);
      expect(isBrowserAgentHardDisabled()).toBe(true);
      rig.host.keepSession(rig.sessionId);
      expect(rig.host.allows(rig.sessionId)).toBe(false);
      expect(rig.hasTool()).toBe(false);
      expect(() => assertManualBrowserAllowed()).not.toThrow();
    } finally {
      await rig.dispose();
    }
  });
});
