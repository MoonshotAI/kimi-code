import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IOAuthService } from '@moonshot-ai/agent-core-v2';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-oauth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KimiAuthFacade, type KimiAuthIdentityChange } from '#/auth';
import { SDKRpcClientV2 } from '#/sdk-rpc-client-v2';
import { TEST_IDENTITY } from './test-identity';

interface ToolkitStub {
  login: (...args: readonly unknown[]) => Promise<unknown>;
  logout: (...args: readonly unknown[]) => Promise<unknown>;
  switchWorkspace: (...args: readonly unknown[]) => Promise<unknown>;
}

describe('KimiAuthFacade identity notifications', () => {
  let homeDir: string;
  let configPath: string;
  let onIdentityChanged: ReturnType<typeof vi.fn<(change: KimiAuthIdentityChange) => void>>;
  let facade: KimiAuthFacade;
  let toolkit: ToolkitStub;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-facade-'));
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    onIdentityChanged = vi.fn<(change: KimiAuthIdentityChange) => void>();
    facade = new KimiAuthFacade({ homeDir, configPath, onIdentityChanged });
    toolkit = Reflect.get(facade, 'toolkit') as ToolkitStub;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('notifies after login provisions the managed config', async () => {
    vi.spyOn(toolkit, 'login').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      provision: {
        providerName: KIMI_CODE_PROVIDER_NAME,
        defaultModel: 'model',
        defaultThinking: false,
        models: [],
      },
    });

    await facade.login();

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('notifies after logout removes the managed token', async () => {
    vi.spyOn(toolkit, 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    await facade.logout();

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('notifies after switching the managed workspace', async () => {
    const target = { kind: 'personal' } as const;
    vi.spyOn(toolkit, 'switchWorkspace').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target,
    });

    await facade.switchWorkspace(target);

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('forwards facade changes into the engine after reloading config', async () => {
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const clientToolkit = Reflect.get(client.auth, 'toolkit') as ToolkitStub;
    vi.spyOn(clientToolkit, 'login').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      provision: {
        providerName: KIMI_CODE_PROVIDER_NAME,
        defaultModel: 'model',
        defaultThinking: false,
        models: [],
      },
    });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await client.auth.login();

      await vi.waitFor(() => expect(changed).toHaveBeenCalledExactlyOnceWith({
        provider: KIMI_CODE_PROVIDER_NAME,
        kind: 'authenticated',
      }));
    } finally {
      await client.close();
    }
  });
});
