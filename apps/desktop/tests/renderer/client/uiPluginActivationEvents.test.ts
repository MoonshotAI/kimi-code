import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
} from '../../../src/renderer/core/api';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import {
  __resetPluginsForTests,
  usePlugins,
} from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  handlePluginConversationFrame,
  startUiPluginHost,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const EMPTY_PERMS: AppPluginUiPermissions = { network: [], sandbox: [], scopes: [] };

function makeDeclarativePluginSummary(input: {
  id: string;
  activationEvents?: string[];
  hasPendingPermissions?: boolean;
}): AppPluginSummary {
  const governance: AppPluginUiGovernance = {
    pluginId: input.id,
    trustLevel: 'sandbox',
    localProcessTrusted: false,
    declaredPermissions: EMPTY_PERMS,
    grantedPermissions: EMPTY_PERMS,
    pendingPermissions: input.hasPendingPermissions
      ? { scopes: ['session:read'] }
      : {},
    hasPendingPermissions: input.hasPendingPermissions === true,
    disabledCapabilities: [],
    effectivePermissions: EMPTY_PERMS,
    scopeMode: 'all',
    enabledWorkspaceIds: [],
    settingsSchema: [],
    settings: {},
    secretSetKeys: [],
    dataDirBytes: 0,
  };
  return {
    id: input.id,
    displayName: input.id,
    version: '0.1.0',
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'custom',
    installedAt: '2026-12-20T00:00:00.000Z',
    trustLevel: 'sandbox',
    engineCompatible: true,
    assetToken: `tok-${input.id}`,
    ui: {
      apiVersion: 1,
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      ...(input.activationEvents !== undefined
        ? { activationEvents: input.activationEvents }
        : {}),
      permissions: EMPTY_PERMS,
      pages: [{ id: 'home', title: 'Home' }],
    },
    uiGovernance: governance,
  };
}

describe('declarative manifest.activationEvents background activation in uiPluginHost', () => {
  let installedList: AppPluginSummary[] = [];

  beforeEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    sessionsStore().activeSessionId = null;
    approvalsStore().approvalsBySession = {};
    approvalsStore().questionsBySession = {};

    setKimiClientDeps({
      track: vi.fn(),
      toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
      t: (key) => key,
      locale: ref('en-US'),
    });

    const api = createFakeKimiWebApi({
      listPluginsState: vi.fn(async () => ({
        plugins: installedList,
        uiPluginsEnabled: true,
        hostVersion: '1.0.0',
      })),
      getPluginAssetUrl: (token, relPath) =>
        `http://127.0.0.1:54999/api/v1/plugin-assets/${token}/${relPath}`,
    });
    initClientApi(api);
  });

  afterEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    sessionsStore().activeSessionId = null;
    approvalsStore().approvalsBySession = {};
    approvalsStore().questionsBySession = {};
  });

  it('auto-boots commandless plugins on onStartup, onSessionOpen, and onToolCall[:<toolName>] while respecting permission gates', async () => {
    installedList = [
      makeDeclarativePluginSummary({
        id: 'startup-companion',
        activationEvents: ['onStartup'],
      }),
      makeDeclarativePluginSummary({
        id: 'unapproved-startup',
        activationEvents: ['onStartup'],
        hasPendingPermissions: true,
      }),
      makeDeclarativePluginSummary({
        id: 'session-watcher',
        activationEvents: ['onSessionOpen'],
      }),
      makeDeclarativePluginSummary({
        id: 'bash-guardian',
        activationEvents: ['onToolCall:Bash'],
      }),
      makeDeclarativePluginSummary({
        id: 'any-tool-observer',
        activationEvents: ['onToolCall'],
      }),
      makeDeclarativePluginSummary({
        id: 'lazy-page-only',
      }),
    ];

    usePlugins().state.uiPluginsEnabled = true;
    startUiPluginHost({ enabled: () => true });
    await vi.waitFor(() => {
      expect(useUiPlugins().hostFrames.value.map((f) => f.pluginId)).toEqual([
        'startup-companion',
      ]);
    });

    sessionsStore().activeSessionId = 'sess-alpha';
    await nextTick();
    expect(useUiPlugins().hostFrames.value.map((f) => f.pluginId)).toEqual([
      'startup-companion',
      'session-watcher',
    ]);

    handlePluginConversationFrame('sess-alpha', 'main', {
      type: 'item.started',
      turn_id: 'turn-1',
      item: {
        item_id: 'call-read-1',
        type: 'tool_call',
        name: 'Read',
        arguments: '{"path":"README.md"}',
        stage: 'running',
      },
    });
    await nextTick();
    expect(useUiPlugins().hostFrames.value.map((f) => f.pluginId)).toEqual([
      'startup-companion',
      'session-watcher',
      'any-tool-observer',
    ]);

    approvalsStore().approvalsBySession = {
      'sess-alpha': [
        {
          approvalId: 'appr-1',
          sessionId: 'sess-alpha',
          toolCallId: 'call-bash-1',
          toolName: 'Bash',
          action: 'Bash',
          description: 'Run test suite',
        },
      ],
    };
    await nextTick();
    expect(useUiPlugins().hostFrames.value.map((f) => f.pluginId)).toEqual([
      'startup-companion',
      'session-watcher',
      'bash-guardian',
      'any-tool-observer',
    ]);
  });
});
