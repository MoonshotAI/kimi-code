import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAssetDownload } from '@moonshot-ai/testkit/services';
import { deferred, programStandIn } from '@moonshot-ai/testkit/fixtures';
import { nextTimeout } from '@moonshot-ai/testkit/vitest/timers';

import type { InstallPluginInput, IPluginService } from '#/features/plugin/app/plugin';
import type { IPluginMarketplaceService } from '#/features/plugin/app/marketplaceService';
import type { ResolvedMarketplacePluginInstallOptions } from '#/features/plugin/app/pluginService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import type { CapabilityEntryContext } from '#/app/capability/entries/context';
import {
  createKimiCuEntry,
  elevatedDittoScript,
  parsePermissionStatus,
  parseWindowsDoctorOutput,
  readAppBundleVersion,
  windowsPowerShellPath,
  windowsPowerShell7Path,
} from '#/app/capability/entries/kimiCu';

function fakeProc(code: number, stdout = '', stderr = ''): IHostProcess {
  return {
    _serviceBrand: undefined,
    pid: 1234,
    exitCode: code,
    stdin: new Writable({
      write: (_c, _e, cb) => {
        cb();
      },
    }),
    stdout: Readable.from([stdout]),
    stderr: Readable.from([stderr]),
    wait: () => Promise.resolve(code),
    kill: () => Promise.resolve(),
    dispose: () => undefined,
  } as IHostProcess;
}

function fakeHostProcess(
  script: Array<{ match: string; code: number; stdout?: string; stderr?: string; hang?: boolean }>,
): { service: IHostProcessService; calls: string[] } {
  const calls: string[] = [];
  const service: IHostProcessService = {
    _serviceBrand: undefined,
    spawn: (command: string, args: readonly string[] = []) => {
      const key = `${command} ${args.join(' ')}`;
      calls.push(key);
      if (key.includes('$matched =')) return Promise.resolve(fakeProc(0, '0'));
      if (key.includes('Get-FileHash') && !script.some((s) => s.match.includes('Get-FileHash'))) return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
      const hit = script.find((s) => key.includes(s.match));
      if (hit?.hang === true) {
        return Promise.resolve({
          _serviceBrand: undefined,
          pid: 1234,
          exitCode: null,
          stdin: new Writable({
            write: (_c, _e, cb) => {
              cb();
            },
          }),
          stdout: Readable.from(['']),
          stderr: Readable.from(['']),
          wait: () => new Promise<number>(() => {}),
          kill: () => Promise.resolve(),
          dispose: () => undefined,
        } as IHostProcess);
      }
      return Promise.resolve(fakeProc(hit?.code ?? 0, hit?.stdout ?? '', hit?.stderr ?? ''));
    },
  } as IHostProcessService;
  return { service, calls };
}

interface FakePlugin {
  id: string;
  enabled: boolean;
  state: string;
  version?: string;
  enabledMcp?: number;
  origin?: 'marketplace' | 'custom' | 'unknown';
  catalogId?: string;
}

function fakeMarketplace(
  entries: readonly { id: string; version?: string; sha256sum?: string }[] = [
    { id: 'kimi-cu', version: '0.5.4' },
    { id: 'kimi-cu-win', version: '0.2.14' },
  ],
): IPluginMarketplaceService {
  return {
    _serviceBrand: undefined,
    listMarketplace: () =>
      Promise.resolve({
        source: 'https://marketplace.example.test/catalog',
        plugins: entries.map((entry) => ({
          id: entry.id,
          displayName: entry.id,
          version: entry.version,
          sha256sum: entry.sha256sum,
          source: `https://marketplace.example.test/${entry.id}.zip`,
        })),
      }),
    isDefaultMarketplace: () => Promise.resolve(true),
    resolveInstall: () => Promise.reject(new Error('unexpected marketplace resolution')),
  };
}

function fakePlugins(
  installed: FakePlugin[],
  onInstall?: () => void | Promise<void>,
): {
  service: IPluginService;
  installs: InstallPluginInput[];
  resolvedInstalls: Array<ResolvedMarketplacePluginInstallOptions['resolved']>;
  enabledCalls: Array<{ id: string; enabled: boolean }>;
  mcpEnabledCalls: Array<{ id: string; server: string; enabled: boolean }>;
} {
  const installs: InstallPluginInput[] = [];
  const resolvedInstalls: Array<ResolvedMarketplacePluginInstallOptions['resolved']> = [];
  const enabledCalls: Array<{ id: string; enabled: boolean }> = [];
  const mcpEnabledCalls: Array<{ id: string; server: string; enabled: boolean }> = [];
  const service = {
    listPlugins: () =>
      Promise.resolve(
        installed.map((p) => ({
          id: p.id,
          displayName: p.id,
          version: p.version,
          enabled: p.enabled,
          state: p.state,
          skillCount: 1,
          mcpServerCount: 1,
          enabledMcpServerCount: p.enabledMcp ?? 1,
          hookCount: 0,
          commandCount: 0,
          hasErrors: false,
          source: 'zip-url',
          origin: p.origin ?? 'custom',
          catalogId: p.catalogId,
        })),
      ),
    withMcpServersSuspended: async <T>(_id: string, task: () => Promise<T>) => task(),
    getPluginInfo: (input: { id: string }) => {
      const existing = installed.find((p) => p.id === input.id);
      return Promise.resolve({
        mcpServers: [
          {
            name: input.id === 'kimi-cu-win' ? 'win' : 'mac',
            runtimeName: input.id === 'kimi-cu-win' ? 'win' : 'mac',
            enabled: (existing?.enabledMcp ?? 1) === 1,
            transport: 'stdio',
          },
        ],
      } as never);
    },
    installPlugin: async (
      input: InstallPluginInput,
      options?: ResolvedMarketplacePluginInstallOptions,
    ) => {
      installs.push(input);
      if (options?.resolved !== undefined) resolvedInstalls.push(options.resolved);
      await onInstall?.();
      const id = options?.resolved.expectedPluginId ?? ('marketplaceId' in input
        ? input.marketplaceId
        : input.source.includes('kimi-cu-win') ? 'kimi-cu-win' : 'kimi-cu');
      const version = options?.resolved.version ??
        ('marketplaceId' in input ? input.expectedVersion : undefined);
      const origin = options?.resolved.origin ??
        ('marketplaceId' in input ? 'marketplace' : 'custom');
      const catalogId = options?.resolved.catalogId ??
        ('marketplaceId' in input ? id : undefined);
      const existing = installed.find((p) => p.id === id);
      if (existing === undefined) {
        installed.push({ id, enabled: true, state: 'ok', version, origin, catalogId });
        return {
          enabled: true,
          mcpServerCount: 1,
          enabledMcpServerCount: 1,
          origin,
          catalogId,
        } as never;
      }
      existing.state = 'ok';
      existing.version = version;
      existing.origin = origin;
      existing.catalogId = catalogId;
      return {
        enabled: existing.enabled,
        mcpServerCount: 1,
        enabledMcpServerCount: existing.enabledMcp ?? 1,
        origin,
        catalogId,
      } as never;
    },
    setPluginEnabled: (input: { id: string; enabled: boolean }) => {
      enabledCalls.push(input);
      const existing = installed.find((p) => p.id === input.id);
      if (existing !== undefined) existing.enabled = input.enabled;
      return Promise.resolve();
    },
    setPluginMcpServerEnabled: (input: { id: string; server: string; enabled: boolean }) => {
      mcpEnabledCalls.push(input);
      const existing = installed.find((p) => p.id === input.id);
      if (existing !== undefined) existing.enabledMcp = input.enabled ? 1 : 0;
      return Promise.resolve();
    },
  } as unknown as IPluginService;
  return { service, installs, resolvedInstalls, enabledCalls, mcpEnabledCalls };
}

describe('parsePermissionStatus', () => {
  it('parses the machine-readable request-permissions output', () => {
    expect(parsePermissionStatus('permissions: accessibility=true screenRecording=true')).toEqual({
      accessibility: true,
      screenRecording: true,
    });
    expect(parsePermissionStatus('permissions: accessibility=true screenRecording=false')).toEqual({
      accessibility: true,
      screenRecording: false,
    });
    expect(parsePermissionStatus('permissionStatus: accessibility=false screenRecording=true')).toEqual({
      accessibility: false,
      screenRecording: true,
    });
    expect(parsePermissionStatus('unknown command')).toBeUndefined();
    expect(parsePermissionStatus('')).toBeUndefined();
  });
});

describe('parseWindowsDoctorOutput', () => {
  it('accepts only an MCP-capable embedded runtime', () => {
    expect(
      parseWindowsDoctorOutput(
        'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
      ),
    ).toEqual({ version: '0.2.14' });
    expect(parseWindowsDoctorOutput('mcp=false\nhelper=embedded')).toBeUndefined();
    expect(parseWindowsDoctorOutput('mcp=true\nhelper=external')).toBeUndefined();
  });
});

describe('windowsPowerShellPath', () => {
  it('always resolves the system Windows PowerShell executable absolutely', () => {
    expect(windowsPowerShellPath('D:\\Windows')).toBe(
      'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(path.win32.isAbsolute(windowsPowerShellPath('relative'))).toBe(true);
    expect(windowsPowerShell7Path('D:\\Program Files')).toBe(
      'D:\\Program Files\\PowerShell\\7\\pwsh.exe',
    );
    expect(path.win32.isAbsolute(windowsPowerShell7Path('relative'))).toBe(true);
  });
});

describe('elevatedDittoScript', () => {
  it('shell-quotes both paths so spaces and metacharacters stay literal', () => {
    expect(elevatedDittoScript('/tmp/kimi cu/app', '/Applications/KimiCU.app')).toBe(
      "/usr/bin/ditto '/tmp/kimi cu/app' '/Applications/KimiCU.app'",
    );
    const script = elevatedDittoScript("$(touch /tmp/pwned); echo '", '/Applications/KimiCU.app');
    expect(script).toBe("/usr/bin/ditto '$(touch /tmp/pwned); echo '\\''' '/Applications/KimiCU.app'");
  });
});

describe('readAppBundleVersion', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'kimi-cu-version-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('reads CFBundleShortVersionString from Info.plist', async () => {
    const plist = path.join(root, 'Info.plist');
    await writeFile(
      plist,
      `<?xml version="1.0"?><plist><dict>
<key>CFBundleShortVersionString</key>
<string>0.4.18</string>
</dict></plist>`,
    );
    expect(await readAppBundleVersion(plist)).toBe('0.4.18');
  });

  it('returns undefined for a missing file', async () => {
    expect(await readAppBundleVersion(path.join(root, 'nope.plist'))).toBeUndefined();
  });
});

describe('kimi-cu entry', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'kimi-cu-entry-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function fakeAppBundle(): Promise<string> {
    const applicationsDir = path.join(root, 'Applications');
    const macosDir = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS');
    await mkdir(macosDir, { recursive: true });
    const appBin = path.join(macosDir, 'kimi-cu');
    await writeFile(appBin, '#!/bin/sh\n');
    await chmod(appBin, 0o755);
    await writeFile(
      path.join(applicationsDir, 'KimiCU.app', 'Contents', 'Info.plist'),
      '<key>CFBundleShortVersionString</key>\n<string>0.5.4</string>',
    );
    return applicationsDir;
  }

  function makeCtx(overrides: Partial<CapabilityEntryContext> = {}): CapabilityEntryContext {
    return {
      platform: 'darwin',
      arch: 'arm64',
      kimiHomeDir: path.join(root, 'kimi-home'),
      userHomeDir: path.join(root, 'user-home'),
      plugins: fakePlugins([]).service,
      marketplace: fakeMarketplace(),
      hostProcess: fakeHostProcess([]).service,
      ...overrides,
    };
  }

  it('supports macOS and Windows x64 under one capability id', () => {
    expect(createKimiCuEntry(makeCtx()).supported).toBe(true);
    expect(createKimiCuEntry(makeCtx({ platform: 'linux' })).supported).toBe(false);
    expect(createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64' }))).toMatchObject({
      id: 'kimi-cu',
      pluginId: 'kimi-cu-win',
      supported: true,
    });
    expect(createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'arm64' })).supported).toBe(
      false,
    );
  });

  it('requires macOS 14.0 (Darwin 23) or later for Kimi Computer Use on macOS', async () => {
    const sonoma = createKimiCuEntry(makeCtx({ osRelease: '23.0.0' }));
    expect(sonoma.supported).toBe(true);
    expect(sonoma.unsupportedReason).toBeUndefined();
    expect(createKimiCuEntry(makeCtx({ osRelease: '25.1.0' })).supported).toBe(true);

    const ventura = createKimiCuEntry(makeCtx({ osRelease: '22.6.0' }));
    expect(ventura.supported).toBe(false);
    expect(ventura.unsupportedReason).toEqual({ code: 'macos-version', minVersion: '14.0' });
    await expect(ventura.install(() => {})).rejects.toThrow(/requires macOS 14\.0 or later/);

    expect(createKimiCuEntry(makeCtx({ platform: 'linux' })).unsupportedReason).toEqual({ code: 'macos' });
    expect(createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'arm64' })).unsupportedReason).toEqual({
      code: 'windows-x64',
    });
  });

  it('labels the Windows capability consistently with its installed plugin', () => {
    expect(createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64' })).displayName).toBe(
      'Kimi Computer Use for Windows',
    );
  });

  it('detects the Windows plugin and signed runtime through doctor', async () => {
    const plugins = fakePlugins([
      { id: 'kimi-cu-win', enabled: true, state: 'ok', version: '0.2.14' },
    ]);
    const host = fakeHostProcess([
      {
        match: '-Command',
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess: host.service,
      }),
    );

    await expect(entry.detect()).resolves.toEqual({
      version: '0.2.14',
      steps: [
        { id: 'plugin', state: 'ok', detail: '0.2.14' },
        { id: 'runtime', state: 'ok', detail: '0.2.14' },
      ],
    });
    expect(host.calls).toHaveLength(1);
    expect(
      host.calls[0]?.startsWith(
        `${windowsPowerShellPath()} -NoProfile -NonInteractive -Command `,
      ),
    ).toBe(true);
  });

  describe.runIf(process.platform === 'win32' && process.arch === 'x64')('with the PowerShell of this computer', () => {
    const DOCTOR = 'version=0.2.14\\r\\nmcp=true\\r\\nhelper=embedded\\r\\nagent=running\\r\\n';

    beforeEach(() => {
      vi.stubEnv('KIMI_CU_WINDOWS_EXE', '');
      vi.stubEnv('KIMI_CU_WINDOWS_HOME', '');
      vi.stubEnv('LOCALAPPDATA', path.join(root, '用户 one', 'Local'));
      vi.stubEnv('ProgramFiles', path.join(root, 'Program Files'));
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function windowsEntry(setupScript: string) {
      return createKimiCuEntry(
        makeCtx({
          platform: 'win32',
          arch: 'x64',
          hostProcess: new HostProcessService(),
          fetchImpl: createAssetDownload(new TextEncoder().encode(setupScript)).fetch,
          detectProbeTimeoutMs: 30_000,
        }),
      );
    }

    it('installs the runtime with the downloaded setup script and then finds it', async () => {
      const staged = path.join(root, 'staged');
      await mkdir(staged);
      await programStandIn(staged, 'kimi-cu', `if (process.argv[2] === 'doctor') process.stdout.write('${DOCTOR}');`);
      vi.stubEnv('STAGED_RUNTIME', staged);
      const entry = windowsEntry(`
$ErrorActionPreference = 'Stop'
$target = Join-Path $env:LOCALAPPDATA 'KimiCU'
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item -Path (Join-Path $env:STAGED_RUNTIME '*') -Destination $target
`);
      expect((await entry.detect()).steps).toContainEqual({ id: 'runtime', state: 'missing' });

      await entry.install(() => undefined);

      await expect(entry.detect()).resolves.toMatchObject({
        version: '0.2.14',
        steps: [{ id: 'plugin', state: 'ok' }, { id: 'runtime', state: 'ok', detail: '0.2.14' }],
      });
    }, 120_000);

    it.each([
      ['throws', 'throw $env:SETUP_ERROR'],
      ['exits with an error', '[Console]::Error.WriteLine($env:SETUP_ERROR); exit 5'],
    ])('shows the readable reason when the setup script %s', async (_name, setupScript) => {
      vi.stubEnv('SETUP_ERROR', '磁盘已满');

      await expect(windowsEntry(setupScript).install(() => undefined)).rejects.toThrow(
        /kimi-cu Windows runtime install failed: [^]*磁盘已满/,
      );
    }, 120_000);
  });

  it('installs Windows with the official setup script and shared plugin wiring', async () => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const doctorResults = [
      { code: 3, stdout: '', stderr: '' },
      {
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
        stderr: '',
      },
    ];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
        }
        if (args.some((arg) => arg.includes('setup_windows.ps1'))) {
          return Promise.resolve(fakeProc(0));
        }
        if (args.includes('-Command')) {
          const result = doctorResults.shift();
          return Promise.resolve(
            fakeProc(
              result?.code ?? 1,
              result?.stdout ?? '',
              result?.stderr ?? 'unexpected doctor',
            ),
          );
        }
        return Promise.resolve(fakeProc(1));
      },
    } as IHostProcessService;
    const { downloads, fetch: fetchImpl } = createAssetDownload(new TextEncoder().encode("Write-Host 'official setup'"));
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl,
      }),
    );
    const reports: Array<[string, number | undefined]> = [];

    await entry.install((step, percent) => reports.push([step, percent]));

    expect(plugins.installs).toEqual([
      { marketplaceId: 'kimi-cu-win', expectedVersion: '0.2.14' },
    ]);
    expect(downloads).toEqual([
      'https://cdn.kimi.com/kimi-computer-use-windows/latest/setup_windows.ps1',
    ]);
    expect(reports).toContainEqual(['plugin', undefined]);
    expect(reports).toContainEqual(['download', 0]);
    expect(reports).toContainEqual(['download', 100]);
    expect(reports).toContainEqual(['runtime', undefined]);
    expect(
      calls.some(
        (call) =>
          call.includes('-ExecutionPolicy Bypass -Command') &&
          call.includes('[Console]::OutputEncoding = $utf8') &&
          call.includes('setup_windows.ps1'),
      ),
    ).toBe(true);
    expect(calls.every((call) => call.startsWith(windowsPowerShellPath()))).toBe(true);
    expect(doctorResults).toEqual([]);
  });

  it('uses trusted PowerShell 7 when system PowerShell cannot run the installer', async () => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const doctorResults = [
      { code: 3, stdout: '', stderr: '' },
      {
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
        stderr: '',
      },
    ];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(
            command === windowsPowerShellPath()
              ? fakeProc(2, '', 'missing commands: Get-FileHash')
              : fakeProc(0, 'PowerShell 7.5.2'),
          );
        }
        if (args.some((arg) => arg.includes('setup_windows.ps1'))) {
          return Promise.resolve(fakeProc(0));
        }
        const result = doctorResults.shift();
        return Promise.resolve(
          fakeProc(result?.code ?? 1, result?.stdout ?? '', result?.stderr ?? 'unexpected doctor'),
        );
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl: createAssetDownload("Write-Host 'official setup'", 27).fetch,
      }),
    );

    await entry.install(() => undefined);

    expect(
      calls.some(
        (call) =>
          call.startsWith(windowsPowerShell7Path()) && call.includes('setup_windows.ps1'),
      ),
    ).toBe(true);
    expect(plugins.installs).toEqual([
      { marketplaceId: 'kimi-cu-win', expectedVersion: '0.2.14' },
    ]);
  });

  it('keeps the Windows runtime detectable after installing through PowerShell 7', async () => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    let runtimeInstalled = false;
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (command === windowsPowerShellPath()) {
          return Promise.reject(new Error('Windows PowerShell cannot launch'));
        }
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 7.5.2'));
        }
        if (args.some((arg) => arg.includes('setup_windows.ps1'))) {
          runtimeInstalled = true;
          return Promise.resolve(fakeProc(0));
        }
        return Promise.resolve(
          runtimeInstalled
            ? fakeProc(
                0,
                'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
              )
            : fakeProc(3),
        );
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl: createAssetDownload("Write-Host 'official setup'", 27).fetch,
      }),
    );

    await entry.install(() => undefined);

    await expect(entry.detect()).resolves.toEqual({
      version: '0.2.14',
      steps: [
        { id: 'plugin', state: 'ok', detail: '0.2.14' },
        { id: 'runtime', state: 'ok', detail: '0.2.14' },
      ],
    });
    expect(
      calls.some(
        (call) =>
          call.startsWith(windowsPowerShell7Path()) && call.includes('setup_windows.ps1'),
      ),
    ).toBe(true);
  });

  it('leaves plugin wiring untouched when no PowerShell can run the installer', async () => {
    const plugins = fakePlugins([]);
    let downloads = 0;
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(
            fakeProc(2, '', `${command}: missing commands: Get-FileHash, Expand-Archive`),
          );
        }
        return Promise.resolve(fakeProc(3));
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl: (() => {
          downloads += 1;
          return Promise.reject(new Error('download should not start'));
        }) as typeof fetch,
      }),
    );

    await expect(entry.install(() => undefined)).rejects.toThrow(
      /requires Windows PowerShell 5\.1 or PowerShell 7.*Get-FileHash, Expand-Archive/,
    );

    expect(plugins.installs).toEqual([]);
    expect(downloads).toBe(0);
  });

  it.each([false, true])('repairs only the Windows plugin without installer cmdlets, process fallback: %s', async (fallback) => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    let downloads = 0;
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: async (command: string, args: readonly string[] = []) => {
        const script = args.join(' ');
        calls.push(`${command} ${script}`);
        if (script.includes('$matched =')) {
          return fallback && command === windowsPowerShellPath()
            ? fakeProc(1, '', 'Get-CimInstance unavailable')
            : fakeProc(0, '0');
        }
        if (script.includes('Get-FileHash')) {
          return fakeProc(2, '', 'missing commands: Expand-Archive, Invoke-WebRequest');
        }
        return fakeProc(0, 'version=0.2.14\nmcp=true\nhelper=embedded\n');
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(makeCtx({
      platform: 'win32',
      arch: 'x64',
      plugins: plugins.service,
      hostProcess,
      fetchImpl: (() => {
        downloads += 1;
        return Promise.reject(new Error('runtime download should not start'));
      }) as typeof fetch,
    }));

    await entry.install(() => undefined);

    expect(plugins.installs).toEqual([{ marketplaceId: 'kimi-cu-win', expectedVersion: '0.2.14' }]);
    expect(downloads).toBe(0);
    expect(calls.some((call) => call.includes('Get-FileHash') || call.includes('setup_windows.ps1'))).toBe(false);
    expect(calls.findLast((call) => call.includes('$matched ='))?.startsWith(
      fallback ? windowsPowerShell7Path() : windowsPowerShellPath(),
    )).toBe(true);
  });

  it('does not install when neither PowerShell can inspect running processes', async () => {
    const plugins = fakePlugins([]);
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: async () => fakeProc(1, '', 'Get-CimInstance unavailable'),
    } as IHostProcessService;
    const entry = createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64', plugins: plugins.service, hostProcess }));

    await expect(entry.install(() => undefined)).rejects.toMatchObject({
      code: 'capability.process_control_failed',
      message: expect.stringContaining('Get-CimInstance unavailable'),
    });
    expect(plugins.installs).toEqual([]);
  });

  it('repairs a missing Windows runtime without replacing a healthy plugin', async () => {
    const plugins = fakePlugins([{ id: 'kimi-cu-win', enabled: true, state: 'ok' }]);
    const doctorResults = [
      { code: 3, stdout: '', stderr: '' },
      {
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
        stderr: '',
      },
    ];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (_command: string, args: readonly string[] = []) => {
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
        }
        if (args.some((arg) => arg.includes('setup_windows.ps1'))) {
          return Promise.resolve(fakeProc(0));
        }
        const result = doctorResults.shift();
        return Promise.resolve(
          fakeProc(result?.code ?? 1, result?.stdout ?? '', result?.stderr ?? 'unexpected doctor'),
        );
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl: createAssetDownload("Write-Host 'official setup'", 27).fetch,
      }),
    );

    await entry.install(() => undefined);

    expect(plugins.installs).toEqual([]);
    expect(doctorResults).toEqual([]);
  });

  it('refreshes the Windows plugin when installation starts fully ready', async () => {
    const plugins = fakePlugins([{ id: 'kimi-cu-win', enabled: true, state: 'ok' }]);
    const doctorResults = [
      {
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
        stderr: '',
      },
      {
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
        stderr: '',
      },
    ];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (_command: string, args: readonly string[] = []) => {
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
        }
        if (args.some((arg) => arg.includes('setup_windows.ps1'))) {
          return Promise.resolve(fakeProc(0));
        }
        const result = doctorResults.shift();
        return Promise.resolve(
          fakeProc(result?.code ?? 1, result?.stdout ?? '', result?.stderr ?? 'unexpected doctor'),
        );
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl: createAssetDownload("Write-Host 'official setup'", 27).fetch,
      }),
    );

    await entry.install(() => undefined);

    expect(plugins.installs).toEqual([
      { marketplaceId: 'kimi-cu-win', expectedVersion: '0.2.14' },
    ]);
    expect(doctorResults).toEqual([]);
  });

  it.each([false, true])('only stops running Windows processes with consent: %s', async (confirmed) => {
    const actions: string[] = [];
    const plugins = fakePlugins([], async () => { actions.push('install'); });
    plugins.service.withMcpServersSuspended = async (_id, task) => {
      actions.push('suspend');
      try { return await task(); } finally { actions.push('resume'); }
    };
    const hostProcess = {
      spawn: async (_command: string, args: readonly string[]) => {
        const script = args.join(' ');
        if (script.includes('$matched =')) {
          if (script.includes('$process.Kill()')) actions.push('stop');
          return fakeProc(0, '1');
        }
        if (script.includes('Get-FileHash')) return fakeProc(0, 'PowerShell 5.1');
        return fakeProc(0, 'version=0.2.14\nmcp=true\nhelper=embedded\n');
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64', plugins: plugins.service, hostProcess }));
    const pending = entry.install(() => undefined, { stopRunningProcesses: confirmed });
    if (confirmed) {
      await pending;
      expect(actions).toEqual(['suspend', 'stop', 'install', 'resume']);
    } else {
      await expect(pending).rejects.toMatchObject({ code: 'capability.processes_running' });
      expect(actions).toEqual([]);
    }
  });

  it('restores MCP connections and aborts installation when process termination fails', async () => {
    const actions: string[] = [];
    const plugins = fakePlugins([]);
    plugins.service.withMcpServersSuspended = async (_id, task) => {
      actions.push('suspend');
      try { return await task(); } finally { actions.push('resume'); }
    };
    const hostProcess = {
      spawn: async (_command: string, args: readonly string[]) => {
        const script = args.join(' ');
        if (script.includes('$process.Kill()')) return fakeProc(1, '', 'Access denied');
        return fakeProc(0, script.includes('$matched =') ? '1' : 'PowerShell 5.1');
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64', plugins: plugins.service, hostProcess }));
    await expect(entry.install(() => undefined, { stopRunningProcesses: true })).rejects.toThrow('Access denied');
    expect(plugins.installs).toEqual([]);
    expect(actions).toEqual(['suspend', 'resume']);
  });

  it('explains how to recover when Windows plugin files are still in use', async () => {
    const busy = Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
    const plugins = fakePlugins([], () => {
      throw busy;
    });
    const host = fakeHostProcess([
      {
        match: '-Command',
        code: 0,
        stdout: 'version=0.2.14\nmcp=true\nhelper=embedded\nagent=running\n',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess: host.service,
      }),
    );

    await expect(entry.install(() => undefined)).rejects.toThrow(
      'Kimi Computer Use plugin files are still in use. Close other applications using the plugin, then install again.',
    );
  });

  it('does not reinstall a healthy Windows runtime when only the plugin is missing', async () => {
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      {
        match: '-Command',
        code: 0,
        stdout: 'version=0.2.14\nmcp=true\nhelper=embedded\nagent=running\n',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess: host.service,
        fetchImpl: (() => Promise.reject(new Error('download should be skipped'))) as never,
      }),
    );
    const reports: string[] = [];

    await entry.install((step) => reports.push(step));

    expect(reports).toEqual(['plugin']);
    expect(host.calls.filter((call) => call.includes('& $exe doctor'))).toHaveLength(1);
  });

  it('detects all four layers with details', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1 (1=enabled); fallback plist exists=false' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=false' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
    );

    const detected = await entry.detect();
    expect(detected.version).toBe('0.5.4');
    expect(detected.steps).toEqual([
      { id: 'plugin', state: 'ok', detail: '0.5.4' },
      { id: 'app', state: 'ok', detail: '0.5.4' },
      { id: 'service', state: 'ok' },
      { id: 'permissions', state: 'missing', detail: 'screenRecording' },
      { id: 'permissions.accessibility', state: 'ok' },
      { id: 'permissions.screenRecording', state: 'missing' },
    ]);
    expect(host.calls.some((call) => call.endsWith(' xpc-ping'))).toBe(true);
    expect(host.calls.some((call) => call.includes('request-permissions'))).toBe(false);
  });

  it('reports missing layers on a bare machine', async () => {
    const entry = createKimiCuEntry(makeCtx({ applicationsDir: path.join(root, 'Applications') }));
    const detected = await entry.detect();
    expect(detected.version).toBeUndefined();
    expect(detected.steps.map((s) => [s.id, s.state])).toEqual([
      ['plugin', 'missing'],
      ['app', 'missing'],
      ['service', 'missing'],
      ['permissions', 'missing'],
      ['permissions.accessibility', 'missing'],
      ['permissions.screenRecording', 'missing'],
    ]);
  });

  it('requests macOS permissions directly without reinstalling plugin or app', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=false' },
      { match: 'request-permissions', code: 0 },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
    );

    await entry.requestPermissions?.();

    expect(host.calls).toEqual([
      `${path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu')} request-permissions --ax --screen`,
    ]);
    expect(plugins.installs).toEqual([]);
    expect(plugins.resolvedInstalls).toEqual([]);
  });

  it('rejects direct macOS permission requests before KimiCU.app is installed', async () => {
    const host = fakeHostProcess([]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir: path.join(root, 'Applications'), hostProcess: host.service }),
    );

    await expect(entry.requestPermissions?.()).rejects.toThrow(/KimiCU\.app is not installed/);
    expect(host.calls).toEqual([]);
  });

  it('propagates non-zero permission-helper exits instead of reporting success', async () => {
    const applicationsDir = await fakeAppBundle();
    const host = fakeHostProcess([
      { match: 'request-permissions', code: 1, stderr: 'xpc service unavailable' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, hostProcess: host.service }),
    );

    await expect(entry.requestPermissions?.()).rejects.toThrow(/xpc service unavailable/);
  });

  it('waits up to 240s for explicit permission requests and treats timeout as unfinished', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const applicationsDir = await fakeAppBundle();
      const host = fakeHostProcess([
        { match: 'request-permissions', code: 0, hang: true },
      ]);
      const entry = createKimiCuEntry(
        makeCtx({ applicationsDir, hostProcess: host.service }),
      );

      let state = 'pending';
      const requesting = entry.requestPermissions!().then(
        () => { state = 'resolved'; },
        () => { state = 'rejected'; },
      );
      await vi.waitFor(() => {
        expect(host.calls.length).toBe(1);
      }, { interval: 5, timeout: 1_000 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state).toBe('pending');
      await vi.advanceTimersByTimeAsync(180_000);
      await requesting;
      expect(state).toBe('resolved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the 15s best-effort permission prompt timeout during install', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const applicationsDir = await fakeAppBundle();
      const plugins = fakePlugins([
        { id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' },
      ]);
      const host = fakeHostProcess([
        { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
        { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=false screenRecording=false' },
        { match: 'request-permissions', code: 0, hang: true },
      ]);
      const entry = createKimiCuEntry(
        makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
      );

      let settled = false;
      const installing = entry.install(() => {}).then(() => { settled = true; });
      await vi.waitFor(() => {
        expect(host.calls.some((call) => call.includes('request-permissions'))).toBe(true);
      }, { interval: 5, timeout: 1_000 });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(5_100);
      await installing;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not expose direct permission requests on Windows', () => {
    const entry = createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64' }));
    expect(entry.requestPermissions).toBeUndefined();
  });

  it('rejects install on non-macOS before any side effect', async () => {
    const plugins = fakePlugins([]);
    const entry = createKimiCuEntry(makeCtx({ platform: 'linux', plugins: plugins.service }));
    await expect(entry.install(() => {})).rejects.toThrow(/only supported on macOS/);
    expect(plugins.installs).toEqual([]);
  });

  it('fails clearly when the wiring plugin is missing from the marketplace', async () => {
    const plugins = fakePlugins([]);
    const entry = createKimiCuEntry(
      makeCtx({
        plugins: plugins.service,
        marketplace: fakeMarketplace([{ id: 'kimi-cu-win', version: '0.2.14' }]),
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(
      'Marketplace plugin "kimi-cu" was not found in the current catalog',
    );
    expect(plugins.installs).toEqual([]);
  });

  it('fails clearly when the marketplace wiring plugin has no version', async () => {
    const plugins = fakePlugins([]);
    const entry = createKimiCuEntry(
      makeCtx({
        plugins: plugins.service,
        marketplace: fakeMarketplace([{ id: 'kimi-cu' }]),
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(
      'Marketplace plugin "kimi-cu" has no version in the current catalog',
    );
    expect(plugins.installs).toEqual([]);
  });

  it('resumes a partial install without repeating completed runtime layers', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        marketplace: fakeMarketplace([
          { id: 'kimi-cu', version: '9.8.7', sha256sum: 'a'.repeat(64) },
        ]),
        hostProcess: host.service,
        fetchImpl: (() => Promise.reject(new Error('download should be skipped'))) as never,
      }),
    );
    const reports: string[] = [];

    await entry.install((step) => reports.push(step));

    expect(plugins.installs).toEqual([
      {
        marketplaceId: 'kimi-cu',
        expectedVersion: '9.8.7',
        expectedSha256: 'a'.repeat(64),
      },
    ]);
    await expect(plugins.service.listPlugins()).resolves.toMatchObject([
      { id: 'kimi-cu', version: '9.8.7', origin: 'marketplace', catalogId: 'kimi-cu' },
    ]);
    expect(reports).toEqual(['plugin']);
    expect(host.calls.every((call) => call.includes('service-status') || call.includes('xpc-ping'))).toBe(true);
  });

  describe('on a Mac where Kimi Code runs as x64', () => {
    const running = [
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ];
    const intel = { match: 'hw.optional.arm64', code: 1, stderr: "sysctl: unknown oid 'hw.optional.arm64'" };
    const rosetta = { match: 'hw.optional.arm64', code: 0, stdout: '1\n' };
    const ARM64_HEADER = [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01];
    const X86_64_HEADER = [0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01];

    async function macWithApp(header: readonly number[] | undefined, chip: typeof intel | typeof rosetta) {
      const applicationsDir = path.join(root, 'Applications');
      const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
      if (header !== undefined) {
        await fakeAppBundle();
        await writeFile(appBin, Buffer.from(header));
      }
      const { downloads, fetch: fetchImpl } = createAssetDownload('app');
      const host = fakeHostProcess([chip, ...running]).service;
      const hostProcess = {
        ...host,
        spawn: async (command: string, args: readonly string[] = []) => {
          if (command === 'ditto' && args[1] === path.join(applicationsDir, 'KimiCU.app')) {
            await fakeAppBundle();
            const intelBuild = String(downloads[0]).includes('x86_64');
            await writeFile(appBin, Buffer.from(intelBuild ? X86_64_HEADER : ARM64_HEADER));
          }
          return host.spawn(command, args);
        },
      } as IHostProcessService;
      const entry = createKimiCuEntry(makeCtx({ arch: 'x64', applicationsDir, hostProcess, fetchImpl }));
      const app = async () => (await entry.detect()).steps.find((step) => step.id === 'app');
      return { entry, app, downloads };
    }

    it('downloads the Intel app on an Intel Mac', async () => {
      const { entry, app, downloads } = await macWithApp(undefined, intel);
      await entry.install(() => {});
      expect(downloads.map(String)).toEqual([expect.stringMatching(/\/latest\/KimiCU-x86_64\.app\.zip$/)]);
      await expect(app()).resolves.toEqual({ id: 'app', state: 'ok', detail: '0.5.4' });
    });

    it('replaces an Apple silicon app that an Intel Mac cannot run', async () => {
      const { entry, app, downloads } = await macWithApp(ARM64_HEADER, intel);
      await expect(app()).resolves.toEqual({ id: 'app', state: 'missing', detail: 'built for Apple silicon, not for this Intel Mac' });
      await entry.install(() => {});
      expect(downloads.map(String)).toEqual([expect.stringMatching(/\/latest\/KimiCU-x86_64\.app\.zip$/)]);
      await expect(app()).resolves.toEqual({ id: 'app', state: 'ok', detail: '0.5.4' });
    });

    it('keeps an Intel app on an Intel Mac', async () => {
      const { app } = await macWithApp(X86_64_HEADER, intel);
      await expect(app()).resolves.toEqual({ id: 'app', state: 'ok', detail: '0.5.4' });
    });

    it('keeps and downloads the Apple silicon app under Rosetta', async () => {
      const installed = await macWithApp(ARM64_HEADER, rosetta);
      await expect(installed.app()).resolves.toEqual({ id: 'app', state: 'ok', detail: '0.5.4' });
      await rm(path.join(root, 'Applications'), { recursive: true });
      const { entry, downloads } = await macWithApp(undefined, rosetta);
      await entry.install(() => {});
      expect(downloads.map(String)).toEqual([expect.stringMatching(/\/latest\/KimiCU\.app\.zip$/)]);
    });
  });

  it('uses the fixed official CDN when the marketplace catalog is unavailable', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        marketplace: {
          ...fakeMarketplace(),
          listMarketplace: () => Promise.reject(new Error('catalog unavailable')),
        },
        hostProcess: host.service,
      }),
    );

    await entry.install(() => {});

    expect(plugins.installs).toEqual([{ marketplaceId: 'kimi-cu' }]);
    expect(plugins.resolvedInstalls).toMatchObject([{
      source: expect.stringContaining('kimi-computer-use/latest/kimi-cu-plugin.zip'),
      origin: 'marketplace',
      catalogId: 'kimi-cu',
      expectedPluginId: 'kimi-cu',
    }]);
    await expect(plugins.service.listPlugins()).resolves.toMatchObject([
      { origin: 'marketplace', catalogId: 'kimi-cu' },
    ]);
  });

  it('uses the fixed official CDN when a custom catalog lacks the capability entry', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        marketplace: {
          ...fakeMarketplace(),
          isDefaultMarketplace: () => Promise.resolve(false),
          listMarketplace: () => Promise.resolve({ source: 'custom', plugins: [] }),
        },
        hostProcess: host.service,
      }),
    );

    await entry.install(() => {});

    expect(plugins.installs).toEqual([{ marketplaceId: 'kimi-cu' }]);
    expect(plugins.resolvedInstalls).toMatchObject([{
      source: expect.stringContaining('kimi-computer-use/latest/kimi-cu-plugin.zip'),
      origin: 'marketplace',
      catalogId: 'kimi-cu',
      expectedPluginId: 'kimi-cu',
    }]);
    await expect(plugins.service.listPlugins()).resolves.toMatchObject([
      { origin: 'marketplace', catalogId: 'kimi-cu' },
    ]);
  });

  it('migrates the exact legacy standalone MCP registration after installing the plugin', async () => {
    const applicationsDir = await fakeAppBundle();
    const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
    const kimiHomeDir = path.join(root, 'kimi-home');
    await mkdir(kimiHomeDir, { recursive: true });
    await writeFile(
      path.join(kimiHomeDir, 'mcp.json'),
      `${JSON.stringify({
        mcpServers: {
          'kimi-cu': { command: appBin, args: ['mcp', '-s', 'user'] },
          custom: { command: 'custom-mcp', args: [] },
        },
      })}\n`,
    );
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        kimiHomeDir,
        plugins: plugins.service,
        hostProcess: host.service,
      }),
    );

    expect((await entry.detect()).steps).toContainEqual({
      id: 'legacy-mcp',
      state: 'missing',
      detail: 'duplicate standalone kimi-cu MCP registration',
      optional: true,
    });
    const reports: string[] = [];
    await entry.install((step) => reports.push(step));

    const migrated = JSON.parse(await readFile(path.join(kimiHomeDir, 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(migrated.mcpServers['kimi-cu']).toBeUndefined();
    expect(migrated.mcpServers['custom']).toEqual({ command: 'custom-mcp', args: [] });
    expect(reports).toEqual(['plugin', 'mcp-config']);
  });

  it('leaves the legacy MCP config untouched when it changes during setup', async () => {
    const applicationsDir = await fakeAppBundle();
    const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
    const kimiHomeDir = path.join(root, 'kimi-home');
    await mkdir(kimiHomeDir, { recursive: true });
    const configPath = path.join(kimiHomeDir, 'mcp.json');
    const legacy = { command: appBin, args: ['mcp', '-s', 'user'] };
    await writeFile(configPath, `${JSON.stringify({ mcpServers: { 'kimi-cu': legacy } })}\n`);
    const concurrentConfig = {
      mcpServers: {
        'kimi-cu': legacy,
        addedDuringSetup: { command: 'another-mcp', args: [] },
      },
    };
    const plugins = fakePlugins([], async () => {
      await writeFile(configPath, `${JSON.stringify(concurrentConfig, null, 2)}\n`);
    });
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        kimiHomeDir,
        plugins: plugins.service,
        hostProcess: host.service,
      }),
    );
    const reports: string[] = [];

    await entry.install((step) => reports.push(step));

    expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual(concurrentConfig);
    expect(reports).toEqual(['plugin']);
  });

  it('does not migrate a customized standalone MCP registration', async () => {
    const applicationsDir = await fakeAppBundle();
    const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
    const kimiHomeDir = path.join(root, 'kimi-home');
    await mkdir(kimiHomeDir, { recursive: true });
    const configPath = path.join(kimiHomeDir, 'mcp.json');
    const custom = {
      mcpServers: {
        'kimi-cu': { command: appBin, args: ['mcp', '-s', 'user'], env: { CUSTOM: '1' } },
      },
    };
    await writeFile(configPath, `${JSON.stringify(custom)}\n`);
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        kimiHomeDir,
        plugins: plugins.service,
        hostProcess: host.service,
      }),
    );

    await entry.install(() => {});

    expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual(custom);
  });

  it('marks probe steps failed instead of throwing when the binary is wedged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const applicationsDir = await fakeAppBundle();
      const plugins = fakePlugins([]);
      const host = fakeHostProcess([
        { match: 'service-status', code: 0, hang: true },
        { match: 'xpc-ping', code: 0, hang: true },
      ]);
      const entry = createKimiCuEntry(
        makeCtx({
          applicationsDir,
          plugins: plugins.service,
          hostProcess: host.service,
        }),
      );

      const serviceProbe = nextTimeout(3_000);
      const detecting = entry.detect();
      await serviceProbe;
      const permissionsProbe = nextTimeout(3_000);
      await vi.advanceTimersByTimeAsync(3_000);
      await permissionsProbe;
      await vi.advanceTimersByTimeAsync(3_000);
      const detected = await detecting;
      expect(detected.steps.find((s) => s.id === 'service')).toEqual({
        id: 'service',
        state: 'failed',
        detail: expect.stringContaining('timed out'),
      });
      expect(detected.steps.filter((s) => s.id.startsWith('permissions.'))).toEqual([
        {
          id: 'permissions.accessibility',
          state: 'failed',
          detail: expect.stringContaining('timed out'),
        },
        {
          id: 'permissions.screenRecording',
          state: 'failed',
          detail: expect.stringContaining('timed out'),
        },
      ]);

      const installServiceProbe = nextTimeout(3_000);
      const installing = expect(entry.install(() => {})).rejects.toThrow(/not running after install/);
      await installServiceProbe;
      const installPermissionsProbe = nextTimeout(3_000);
      await vi.advanceTimersByTimeAsync(3_000);
      await installPermissionsProbe;
      const serviceStartup = nextTimeout(1_000);
      await vi.advanceTimersByTimeAsync(3_000);
      await serviceStartup;
      const verificationProbe = nextTimeout(3_000);
      await vi.advanceTimersByTimeAsync(1_000);
      await verificationProbe;
      await vi.advanceTimersByTimeAsync(3_000);
      await installing;
      expect(plugins.installs).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('re-enables a previously disabled wiring plugin during setup', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: false, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
    );

    await entry.install(() => {});
    expect(plugins.enabledCalls).toEqual([{ id: 'kimi-cu', enabled: true }]);
  });

  it('refreshes the wiring plugin when permissions are the only missing layer', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([
      { id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' },
    ]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=false',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
    );

    await entry.install(() => {});

    expect(plugins.installs).toEqual([
      { marketplaceId: 'kimi-cu', expectedVersion: '0.5.4' },
    ]);
  });

  it('continues the replacement when the old-binary cleanup hangs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const applicationsDir = await fakeAppBundle();
      const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
      const host = fakeHostProcess([
        { match: 'uninstall', code: 0, hang: true },
        { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
        { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
      ]);
      const fetchImpl = createAssetDownload(new Uint8Array([1, 2, 3])).fetch;
      const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
      const cleanupStarted = deferred();
      const hostProcess = {
        spawn: async (command: string, args: readonly string[] = []) => {
          const proc = await host.service.spawn(command, args);
          if (args[0] === 'uninstall') cleanupStarted.resolve();
          if (command === 'ditto' && String(args.at(-1)).includes('KimiCU.app')) {
            await mkdir(path.dirname(appBin), { recursive: true });
            await writeFile(appBin, '#!/bin/sh\n');
            await chmod(appBin, 0o755);
          }
          return proc;
        },
      } as IHostProcessService;
      const entry = createKimiCuEntry(
        makeCtx({
          applicationsDir,
          plugins: plugins.service,
          hostProcess,
          fetchImpl,
        }),
      );

      const installing = entry.install(() => {});
      await cleanupStarted.promise;
      const cleanupTimeout = nextTimeout(30_000);
      await cleanupTimeout;
      const cleanupGrace = nextTimeout(1_000);
      const cleanedUp = Promise.race([cleanupGrace, installing]);
      await vi.advanceTimersByTimeAsync(30_000);
      await cleanedUp;
      const serviceStartup = nextTimeout(1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      await serviceStartup;
      await vi.advanceTimersByTimeAsync(1_000);
      await installing;
      expect(host.calls.some((call) => call.includes('ditto'))).toBe(true);
      expect(host.calls.some((call) => call.includes('pkill') && call.includes('+mcp'))).toBe(false);
      expect(host.calls.some((call) => call.includes('pkill') && call.includes('+service'))).toBe(true);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('reports the plugin layer missing when its MCP server is disabled', async () => {
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4', enabledMcp: 0 }]);
    const entry = createKimiCuEntry(makeCtx({ plugins: plugins.service }));

    const detected = await entry.detect();
    expect(detected.steps.find((s) => s.id === 'plugin')).toEqual({
      id: 'plugin',
      state: 'missing',
      detail: 'mcp 0/1 enabled',
    });
  });

  it('re-enables disabled MCP servers during setup', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4', enabledMcp: 0 }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=true screenRecording=true' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
    );

    await entry.install(() => {});
    expect(plugins.mcpEnabledCalls).toEqual([{ id: 'kimi-cu', server: 'mac', enabled: true }]);
  });

  it('never stops the old service when the downloaded archive is corrupt', async () => {
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'ditto -x -k', code: 1, stderr: 'ditto: Not a zip file' },
    ]);
    const { downloads, fetch: fetchImpl } = createAssetDownload(new TextEncoder().encode('<html>captive portal</html>'), 26);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir: path.join(root, 'Applications'),
        plugins: plugins.service,
        hostProcess: host.service,
        fetchImpl,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/Failed to unzip/);
    expect(downloads).toEqual(['https://cdn.kimi.com/kimi-computer-use/latest/KimiCU.app.zip']);
    expect(host.calls.some((call) => call.includes('uninstall'))).toBe(false);
    expect(host.calls.some((call) => call.includes('bootout'))).toBe(false);
    expect(host.calls.some((call) => call.includes('pkill'))).toBe(false);
  });

  it('reads a bundle missing its Info.plist as a broken install', async () => {
    const applicationsDir = await fakeAppBundle();
    await rm(path.join(applicationsDir, 'KimiCU.app', 'Contents', 'Info.plist'));
    const entry = createKimiCuEntry(makeCtx({ applicationsDir }));

    const detected = await entry.detect();
    expect(detected.steps.find((s) => s.id === 'app')?.state).toBe('missing');
  });

  it.skipIf(process.platform === 'win32')('reads a non-executable leftover app binary as a broken install', async () => {
    const applicationsDir = await fakeAppBundle();
    await chmod(path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu'), 0o644);
    const entry = createKimiCuEntry(makeCtx({ applicationsDir }));

    const detected = await entry.detect();
    expect(detected.steps.find((s) => s.id === 'app')).toEqual({
      id: 'app',
      state: 'missing',
      detail: 'not executable',
    });
  });
});
