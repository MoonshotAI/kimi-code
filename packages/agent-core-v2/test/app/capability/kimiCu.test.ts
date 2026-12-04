import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { createHash } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

import type { FetchLike } from '#/_base/utils/fetchLike';
import type { CapabilityEntryContext } from '#/app/capability/entries/context';
import {
  createKimiCuEntry,
  elevatedSwapScript,
  parsePermissionStatus,
  parseWindowsDoctorOutput,
  readAppBundleVersion,
  resolveWindowsCuExe,
  windowsCuExeCandidates,
  windowsPowerShellPath,
  windowsPowerShell7Path,
} from '#/app/capability/entries/kimiCu';
import type { IPluginMarketplaceService } from '#/app/plugin/marketplaceService';
import type { InstallPluginInput, IPluginService } from '#/app/plugin/plugin';
import type { ResolvedMarketplacePluginInstallOptions } from '#/app/plugin/pluginService';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';

const WINDOWS_SETUP_BODY = "Write-Host 'official setup'";



function windowsSetupFetch(): FetchLike {
  const bytes = new TextEncoder().encode(WINDOWS_SETUP_BODY);
  const digest = createHash('sha256').update(bytes).digest('hex');
  return ((url: string) => {
    const payload = url.endsWith('.sha256')
      ? new TextEncoder().encode(`${digest}  setup_windows.ps1\n`)
      : bytes;
    return Promise.resolve(
      new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.length) },
      }),
    );
  }) as FetchLike;
}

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
    dispose: () => {},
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
          dispose: () => {},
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
      const id =
        options?.resolved.expectedPluginId ??
        ('marketplaceId' in input
          ? input.marketplaceId
          : input.source.includes('kimi-cu-win')
            ? 'kimi-cu-win'
            : 'kimi-cu');
      const version =
        options?.resolved.version ??
        ('marketplaceId' in input ? input.expectedVersion : undefined);
      const origin =
        options?.resolved.origin ?? ('marketplaceId' in input ? 'marketplace' : 'custom');
      const catalogId =
        options?.resolved.catalogId ?? ('marketplaceId' in input ? id : undefined);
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
    expect(
      parsePermissionStatus('permissionStatus: accessibility=false screenRecording=true'),
    ).toEqual({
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

describe('windowsCuExeCandidates', () => {
  it('keeps the exact candidate order and expansion of the doctor script', () => {
    expect(
      windowsCuExeCandidates({
        KIMI_CU_WINDOWS_EXE: 'D:\\explicit\\kimi-cu.exe',
        KIMI_CU_WINDOWS_HOME: 'D:\\home',
        LOCALAPPDATA: 'D:\\local',
        ProgramFiles: 'D:\\program',
      }),
    ).toEqual([
      'D:\\explicit\\kimi-cu.exe',
      'D:\\home\\kimi-cu.exe',
      'D:\\local\\KimiCU\\kimi-cu.exe',
      'D:\\program\\KimiCU\\kimi-cu.exe',
    ]);
    expect(
      windowsCuExeCandidates({ KIMI_CU_WINDOWS_EXE: undefined, LOCALAPPDATA: 'D:\\local' }),
    ).toEqual(['D:\\local\\KimiCU\\kimi-cu.exe']);
  });

  it('drops blank candidates like the script whitespace filter', () => {
    expect(
      windowsCuExeCandidates({
        KIMI_CU_WINDOWS_EXE: '   ',
        KIMI_CU_WINDOWS_HOME: '',
        LOCALAPPDATA: '',
        ProgramFiles: '',
      }),
    ).toEqual([]);
  });
});

describe('resolveWindowsCuExe', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'kimi-cu-resolve-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('returns the first candidate that is a file and skips directories', async () => {
    const directory = path.join(root, 'as-directory');
    await mkdir(path.join(directory, 'kimi-cu.exe'), { recursive: true });
    const file = path.join(root, 'kimi-cu.exe');
    await writeFile(file, '');

    await expect(
      resolveWindowsCuExe([path.join(root, 'missing.exe'), directory, file]),
    ).resolves.toBe(file);
    await expect(resolveWindowsCuExe([directory, path.join(root, 'missing.exe')])).resolves.toBe(
      undefined,
    );
  });
});

describe('elevatedSwapScript', () => {
  it('swaps the staged bundle in under one shell-quoted transaction', () => {
    expect(
      elevatedSwapScript('/tmp/kimi cu/app', '/Applications/KimiCU.app', '/Applications/x.new-1-2'),
    ).toBe(
      "set -e; rm -rf '/Applications/KimiCU.app.bak'; rm -rf '/Applications/x.new-1-2'; " +
        "/usr/bin/ditto '/tmp/kimi cu/app' '/Applications/x.new-1-2'; " +
        "if [ -e '/Applications/KimiCU.app' ]; then /bin/mv '/Applications/KimiCU.app' '/Applications/KimiCU.app.bak'; fi; " +
        "if ! /bin/mv '/Applications/x.new-1-2' '/Applications/KimiCU.app'; then " +
        "if [ -e '/Applications/KimiCU.app.bak' ]; then /bin/mv '/Applications/KimiCU.app.bak' '/Applications/KimiCU.app'; fi; " +
        'exit 1; fi; ' +
        "rm -rf '/Applications/KimiCU.app.bak'",
    );
  });

  it('shell-quotes every path so spaces and metacharacters stay literal', () => {
    const script = elevatedSwapScript(
      "$(touch /tmp/pwned); echo '",
      '/Applications/KimiCU.app',
      '/Applications/KimiCU.app.new-x',
    );
    expect(script).toContain("/usr/bin/ditto '$(touch /tmp/pwned); echo '\\'''");
    expect(script).not.toContain('ditto $(touch');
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
  const windowsEnvKeys = [
    'KIMI_CU_WINDOWS_EXE',
    'KIMI_CU_WINDOWS_HOME',
    'LOCALAPPDATA',
    'ProgramFiles',
  ] as const;
  let savedWindowsEnv: Map<string, string | undefined>;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'kimi-cu-entry-'));
    savedWindowsEnv = new Map(windowsEnvKeys.map((key) => [key, process.env[key]]));
    for (const key of windowsEnvKeys) delete process.env[key];
  });
  afterEach(async () => {
    for (const key of windowsEnvKeys) {
      const previous = savedWindowsEnv.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    await rm(root, { recursive: true, force: true });
  });

  function hideWindowsCandidates(): void {
    process.env['LOCALAPPDATA'] = path.join(root, 'no-local-app-data');
    process.env['ProgramFiles'] = path.join(root, 'no-program-files');
  }

  async function fakeWindowsExe(): Promise<string> {
    const exe = path.join(root, 'KimiCU', 'kimi-cu.exe');
    await mkdir(path.dirname(exe), { recursive: true });
    await writeFile(exe, '');
    process.env['KIMI_CU_WINDOWS_EXE'] = exe;
    return exe;
  }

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
    expect(createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'arm64' })).supported).toBe(false);
  });

  it('labels the Windows capability consistently with its installed plugin', () => {
    expect(createKimiCuEntry(makeCtx({ platform: 'win32', arch: 'x64' })).displayName).toBe(
      'Kimi Computer Use for Windows',
    );
  });

  it('detects the Windows plugin and signed runtime through doctor', async () => {
    const exe = await fakeWindowsExe();
    const plugins = fakePlugins([
      { id: 'kimi-cu-win', enabled: true, state: 'ok', version: '0.2.14' },
    ]);
    const host = fakeHostProcess([
      {
        match: 'kimi-cu.exe doctor',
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
    expect(host.calls).toEqual([`${exe} doctor`]);
  });

  it('reports the Windows runtime missing without spawning anything on a bare machine', async () => {
    hideWindowsCandidates();
    const host = fakeHostProcess([]);
    const entry = createKimiCuEntry(
      makeCtx({ platform: 'win32', arch: 'x64', hostProcess: host.service }),
    );

    await expect(entry.detect()).resolves.toEqual({
      version: undefined,
      steps: [
        { id: 'plugin', state: 'missing' },
        { id: 'runtime', state: 'missing' },
      ],
    });
    expect(host.calls).toEqual([]);
  });

  it('falls back to the PowerShell doctor script when the resolved runtime cannot be launched', async () => {
    const exe = await fakeWindowsExe();
    const calls: string[] = [];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (command === exe) return Promise.reject(new Error('launch failed'));
        return Promise.resolve(
          fakeProc(0, 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n'),
        );
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({ platform: 'win32', arch: 'x64', hostProcess }),
    );

    await expect(entry.detect()).resolves.toMatchObject({
      steps: [
        { id: 'plugin', state: 'missing' },
        { id: 'runtime', state: 'ok', detail: '0.2.14' },
      ],
    });
    expect(calls[0]).toBe(`${exe} doctor`);
    expect(calls[1]?.startsWith(`${windowsPowerShellPath()} -NoProfile -NonInteractive -Command `)).toBe(
      true,
    );
  });

  it('reports a failing Windows doctor with the same detail as before', async () => {
    const exe = await fakeWindowsExe();
    const host = fakeHostProcess([
      { match: 'kimi-cu.exe doctor', code: 1, stderr: 'runtime unhealthy' },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ platform: 'win32', arch: 'x64', hostProcess: host.service }),
    );

    const detected = await entry.detect();
    expect(detected.steps.find((step) => step.id === 'runtime')).toEqual({
      id: 'runtime',
      state: 'failed',
      detail: 'runtime unhealthy',
    });
    expect(host.calls).toEqual([`${exe} doctor`]);
  });

  it('installs Windows with the official setup script and shared plugin wiring', async () => {
    const exe = await fakeWindowsExe();
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const doctorResults = [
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
        if (command === exe) return Promise.resolve(fakeProc(3));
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
    const fetchImpl = windowsSetupFetch();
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
    expect(
      calls
        .filter((call) => call !== `${exe} doctor`)
        .every((call) => call.startsWith(windowsPowerShellPath())),
    ).toBe(true);
    expect(doctorResults).toEqual([]);
  });

  it('rejects a Windows setup download whose published checksum does not match', async () => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (args.some((arg) => arg.includes('$matched ='))) {
          return Promise.resolve(fakeProc(0, '0'));
        }
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
        }
        return Promise.resolve(fakeProc(0));
      },
    } as IHostProcessService;
    const fetchImpl = ((url: string) => {
      if (url.endsWith('.sha256')) {
        const bytes = new TextEncoder().encode('0'.repeat(64));
        return Promise.resolve(
          new Response(bytes, { status: 200, headers: { 'content-length': '64' } }),
        );
      }
      const bytes = new TextEncoder().encode("Write-Host 'official setup'");
      return Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: { 'content-length': String(bytes.length) },
        }),
      );
    }) as FetchLike;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/Checksum mismatch/);
    expect(calls.some((call) => call.includes('setup_windows.ps1'))).toBe(false);
  });

  it('refuses to run the Windows setup script when its checksum file cannot be downloaded', async () => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
        }
        return Promise.resolve(fakeProc(0));
      },
    } as IHostProcessService;
    const fetchImpl = ((url: string) => {
      if (url.endsWith('.sha256')) {
        return Promise.reject(new Error('checksum host unreachable'));
      }
      const bytes = new TextEncoder().encode(WINDOWS_SETUP_BODY);
      return Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: { 'content-length': String(bytes.length) },
        }),
      );
    }) as FetchLike;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/published SHA-256 checksum/);
    expect(calls.some((call) => call.includes('setup_windows.ps1'))).toBe(false);
  });

  it('refuses to run the Windows setup script when the published checksum is malformed', async () => {
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (args.some((arg) => arg.includes('$matched ='))) return Promise.resolve(fakeProc(0, '0'));
        if (args.some((arg) => arg.includes('Get-FileHash'))) {
          return Promise.resolve(fakeProc(0, 'PowerShell 5.1'));
        }
        return Promise.resolve(fakeProc(0));
      },
    } as IHostProcessService;
    const fetchImpl = ((url: string) => {
      const body = url.endsWith('.sha256') ? 'not-a-digest' : WINDOWS_SETUP_BODY;
      const bytes = new TextEncoder().encode(body);
      return Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: { 'content-length': String(bytes.length) },
        }),
      );
    }) as FetchLike;
    const entry = createKimiCuEntry(
      makeCtx({
        platform: 'win32',
        arch: 'x64',
        plugins: plugins.service,
        hostProcess,
        fetchImpl,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/published SHA-256 checksum/);
    expect(calls.some((call) => call.includes('setup_windows.ps1'))).toBe(false);
  });

  it('uses trusted PowerShell 7 when system PowerShell cannot run the installer', async () => {
    const exe = await fakeWindowsExe();
    const plugins = fakePlugins([]);
    const calls: string[] = [];
    const doctorResults = [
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
        if (command === exe) return Promise.resolve(fakeProc(3));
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
        fetchImpl: windowsSetupFetch(),
      }),
    );

    await entry.install(() => {});

    expect(
      calls.some(
        (call) => call.startsWith(windowsPowerShell7Path()) && call.includes('setup_windows.ps1'),
      ),
    ).toBe(true);
    expect(plugins.installs).toEqual([
      { marketplaceId: 'kimi-cu-win', expectedVersion: '0.2.14' },
    ]);
  });

  it('keeps the Windows runtime detectable after installing through PowerShell 7', async () => {
    await fakeWindowsExe();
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
            ? fakeProc(0, 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n')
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
        fetchImpl: windowsSetupFetch(),
      }),
    );

    await entry.install(() => {});

    await expect(entry.detect()).resolves.toEqual({
      version: '0.2.14',
      steps: [
        { id: 'plugin', state: 'ok', detail: '0.2.14' },
        { id: 'runtime', state: 'ok', detail: '0.2.14' },
      ],
    });
    expect(
      calls.some(
        (call) => call.startsWith(windowsPowerShell7Path()) && call.includes('setup_windows.ps1'),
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
        }) as FetchLike,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(
      /requires Windows PowerShell 5\.1 or PowerShell 7.*Get-FileHash, Expand-Archive/,
    );

    expect(plugins.installs).toEqual([]);
    expect(downloads).toBe(0);
  });

  it.each([false, true])('repairs only the Windows plugin without installer cmdlets, process fallback: %s', async (fallback) => {
    await fakeWindowsExe();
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
      }) as FetchLike,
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
    const exe = await fakeWindowsExe();
    const plugins = fakePlugins([{ id: 'kimi-cu-win', enabled: true, state: 'ok' }]);
    const doctorResults = [
      {
        code: 0,
        stdout: 'version=0.2.14\r\nmcp=true\r\nhelper=embedded\r\nagent=running\r\n',
        stderr: '',
      },
    ];
    const hostProcess = {
      _serviceBrand: undefined,
      spawn: (command: string, args: readonly string[] = []) => {
        if (command === exe) return Promise.resolve(fakeProc(3));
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
        fetchImpl: windowsSetupFetch(),
      }),
    );

    await entry.install(() => {});

    expect(plugins.installs).toEqual([]);
    expect(doctorResults).toEqual([]);
  });

  it('refreshes the Windows plugin when installation starts fully ready', async () => {
    const exe = await fakeWindowsExe();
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
      spawn: (command: string, args: readonly string[] = []) => {
        if (command === exe) {
          const direct = doctorResults.shift();
          return Promise.resolve(
            fakeProc(direct?.code ?? 1, direct?.stdout ?? '', direct?.stderr ?? 'unexpected doctor'),
          );
        }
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
        fetchImpl: windowsSetupFetch(),
      }),
    );

    await entry.install(() => {});

    expect(plugins.installs).toEqual([
      { marketplaceId: 'kimi-cu-win', expectedVersion: '0.2.14' },
    ]);
    expect(doctorResults).toEqual([]);
  });

  it.each([false, true])('only stops running Windows processes with consent: %s', async (confirmed) => {
    await fakeWindowsExe();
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

    await expect(entry.install(() => {})).rejects.toThrow(
      'Kimi Computer Use plugin files are still in use. Close other applications using the plugin, then install again.',
    );
  });

  it('does not reinstall a healthy Windows runtime when only the plugin is missing', async () => {
    const exe = await fakeWindowsExe();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      {
        match: 'kimi-cu.exe doctor',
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
    expect(host.calls.filter((call) => call === `${exe} doctor`)).toHaveLength(1);
  });

  it('detects all four layers with details', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      {
        match: 'service-status',
        code: 0,
        stdout: 'SMAppService status=1 (1=enabled); fallback plist exists=false',
      },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=false',
      },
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

    const requesting = (entry.requestPermissions as () => Promise<void>)();
    const error = await requesting.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(error)).toMatch(/KimiCU\.app is not installed/);
    expect(host.calls).toEqual([]);
  });

  it('propagates non-zero permission-helper exits instead of reporting success', async () => {
    const applicationsDir = await fakeAppBundle();
    const host = fakeHostProcess([
      { match: 'request-permissions', code: 1, stderr: 'xpc service unavailable' },
    ]);
    const entry = createKimiCuEntry(makeCtx({ applicationsDir, hostProcess: host.service }));

    const requesting = (entry.requestPermissions as () => Promise<void>)();
    const error = await requesting.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(error)).toMatch(/xpc service unavailable/);
  });

  it('waits up to 240s for explicit permission requests and treats timeout as unfinished', async () => {
    jest.useFakeTimers();
    try {
      const applicationsDir = await fakeAppBundle();
      const host = fakeHostProcess([{ match: 'request-permissions', code: 0, hang: true }]);
      const entry = createKimiCuEntry(makeCtx({ applicationsDir, hostProcess: host.service }));

      let state = 'pending';
      const requesting = entry.requestPermissions!().then(
        () => {
          state = 'resolved';
          return state;
        },
        () => {
          state = 'rejected';
          return state;
        },
      );
      for (let index = 0; index < 100; index += 1) {
        await access(tmpdir());
      }
      expect(host.calls.length).toBe(1);
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(state).toBe('pending');
      jest.advanceTimersByTime(180_000);
      await requesting;
      expect(state).toBe('resolved');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the 15s best-effort permission prompt timeout during install', async () => {
    jest.useFakeTimers();
    try {
      const applicationsDir = await fakeAppBundle();
      const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
      const host = fakeHostProcess([
        { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
        { match: 'xpc-ping', code: 0, stdout: 'permissionStatus: accessibility=false screenRecording=false' },
        { match: 'request-permissions', code: 0, hang: true },
      ]);
      const entry = createKimiCuEntry(
        makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
      );

      let settled = false;
      const installing = entry.install(() => {}).then(() => {
        settled = true;
        return settled;
      });
      for (let index = 0; index < 100; index += 1) {
        await access(tmpdir());
      }
      expect(host.calls.some((call) => call.includes('request-permissions'))).toBe(true);
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
      jest.advanceTimersByTime(10_000);
      expect(settled).toBe(false);
      jest.advanceTimersByTime(5_100);
      await installing;
      expect(settled).toBe(true);
    } finally {
      jest.useRealTimers();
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

  it('uses the fixed official CDN when the marketplace catalog is unavailable', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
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
    expect(plugins.resolvedInstalls).toMatchObject([
      {
        source: expect.stringContaining('kimi-computer-use/latest/kimi-cu-plugin.zip'),
        origin: 'marketplace',
        catalogId: 'kimi-cu',
        expectedPluginId: 'kimi-cu',
      },
    ]);
    await expect(plugins.service.listPlugins()).resolves.toMatchObject([
      { origin: 'marketplace', catalogId: 'kimi-cu' },
    ]);
  });

  it('uses the fixed official CDN when a custom catalog lacks the capability entry', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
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
    expect(plugins.resolvedInstalls).toMatchObject([
      {
        source: expect.stringContaining('kimi-computer-use/latest/kimi-cu-plugin.zip'),
        origin: 'marketplace',
        catalogId: 'kimi-cu',
        expectedPluginId: 'kimi-cu',
      },
    ]);
  });

  it('resumes a partial install without repeating completed runtime layers', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        hostProcess: host.service,
        fetchImpl: (() => Promise.reject(new Error('download should be skipped'))) as never,
      }),
    );
    const reports: string[] = [];

    await entry.install((step) => reports.push(step));

    expect(plugins.installs).toHaveLength(1);
    expect(reports).toEqual(['plugin']);
    expect(
      host.calls.every((call) => call.includes('service-status') || call.includes('xpc-ping')),
    ).toBe(true);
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
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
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
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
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
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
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
        detectProbeTimeoutMs: 5,
        serviceStartSettleMs: 0,
      }),
    );

    const detected = await entry.detect();
    expect(detected.steps.find((s) => s.id === 'service')).toEqual({
      id: 'service',
      state: 'failed',
      detail: expect.stringContaining('timed out'),
    });
    expect(detected.steps.find((s) => s.id === 'permissions')).toEqual({
      id: 'permissions',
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

    await expect(entry.install(() => {})).rejects.toThrow(/not running after install/);
    expect(plugins.installs).toHaveLength(1);
  });

  it('re-enables a previously disabled wiring plugin during setup', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: false, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({ applicationsDir, plugins: plugins.service, hostProcess: host.service }),
    );

    await entry.install(() => {});
    expect(plugins.enabledCalls).toEqual([{ id: 'kimi-cu', enabled: true }]);
  });

  it('refreshes the wiring plugin when permissions are the only missing layer', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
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
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'uninstall', code: 0, hang: true },
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
    ]);
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-length': '3' },
        }),
      )) as never;
    const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
    const hostProcess = {
      spawn: async (command: string, args: readonly string[] = []) => {
        const proc = await host.service.spawn(command, args);
        const destination = String(args.at(-1));
        if (
          command === 'ditto' &&
          (destination.includes('KimiCU.app') || args[0]?.includes('KimiCU.app'))
        ) {
          const stampedBin = destination.includes('KimiCU.app')
            ? path.join(destination, 'Contents', 'MacOS', 'kimi-cu')
            : appBin;
          await mkdir(path.dirname(stampedBin), { recursive: true });
          await writeFile(stampedBin, '#!/bin/sh\n');
          await chmod(stampedBin, 0o755);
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
        commandTimeoutMs: 5,
        processStopSettleMs: 0,
        serviceStartSettleMs: 0,
      }),
    );

    await entry.install(() => {});
    expect(host.calls.some((call) => call.includes('ditto'))).toBe(true);
    expect(host.calls.some((call) => call.includes('pkill') && call.includes('+mcp'))).toBe(false);
    expect(host.calls.some((call) => call.includes('pkill') && call.includes('+service'))).toBe(
      true,
    );
  });

  it('reports the plugin layer missing when its MCP server is disabled', async () => {
    const plugins = fakePlugins([
      { id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4', enabledMcp: 0 },
    ]);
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
    const plugins = fakePlugins([
      { id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4', enabledMcp: 0 },
    ]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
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
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(new TextEncoder().encode('<html>captive portal</html>'), {
          status: 200,
          headers: { 'content-length': '26' },
        }),
      )) as never;
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir: path.join(root, 'Applications'),
        plugins: plugins.service,
        hostProcess: host.service,
        fetchImpl,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/Failed to unzip/);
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
    if (process.platform === 'win32') {
      expect(detected.steps.find((s) => s.id === 'app')?.state).toBe('ok');
      return;
    }
    expect(detected.steps.find((s) => s.id === 'app')).toEqual({
      id: 'app',
      state: 'missing',
      detail: 'not executable',
    });
  });

  async function installableMacSetup(
    host: { service: IHostProcessService; calls: string[] },
    appBody: string,
  ): Promise<{ hostProcess: IHostProcessService }> {
    const placeBundle = async (source: string, target: string): Promise<void> => {
      await mkdir(path.join(target, 'Contents', 'MacOS'), { recursive: true });
      const sourceBin = path.join(source, 'Contents', 'MacOS', 'kimi-cu');
      const body = await readFile(sourceBin, 'utf8').catch(() => appBody);
      const bin = path.join(target, 'Contents', 'MacOS', 'kimi-cu');
      await writeFile(bin, body);
      await chmod(bin, 0o755);
      await writeFile(
        path.join(target, 'Contents', 'Info.plist'),
        '<key>CFBundleShortVersionString</key>\n<string>0.5.5</string>',
      );
    };
    const hostProcess = {
      spawn: async (command: string, args: readonly string[] = []) => {
        const proc = await host.service.spawn(command, args);
        const destination = String(args.at(-1));
        const source = String(args[0]);
        if (command === 'ditto') {
          const from = args[0] === '-x' ? String(args[2]) : source;
          if (args[0] === '-x') {
            await placeBundle(path.join(from, 'KimiCU.app'), path.join(destination, 'KimiCU.app'));
          } else if (destination.includes('KimiCU.app')) {
            await placeBundle(from, destination);
          }
        }
        return proc;
      },
    } as IHostProcessService;
    return { hostProcess };
  }

  const macFetchImpl = (() =>
    Promise.resolve(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-length': '3' },
      }),
    )) as never;

  it('keeps the installed app when the staged copy cannot be made', async () => {
    const applicationsDir = await fakeAppBundle();
    const appBin = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'MacOS', 'kimi-cu');
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'ditto -x -k', code: 0 },
      { match: 'ditto', code: 1, stderr: 'ditto: Copy failed' },
      { match: 'osascript', code: 1, stderr: 'User canceled.' },
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
    ]);
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        hostProcess: host.service,
        fetchImpl: macFetchImpl,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/Failed to install KimiCU\.app/);
    expect(await readFile(appBin, 'utf8')).toBe('#!/bin/sh\n');
    expect(host.calls.some((call) => call.includes('uninstall'))).toBe(false);
  });

  it('restores the installed app when the staged swap fails', async () => {
    const applicationsDir = await fakeAppBundle();
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
    ]);
    const { hostProcess } = await installableMacSetup(host, '#!/bin/sh\n');
    const offendingHost = {
      spawn: async (command: string, args: readonly string[] = []) => {
        const proc = await hostProcess.spawn(command, args);
        if (command === 'ditto' && String(args.at(-1)).includes('.new-')) {
          await rm(String(args.at(-1)), { recursive: true, force: true });
        }
        return proc;
      },
    } as IHostProcessService;
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        hostProcess: offendingHost,
        fetchImpl: macFetchImpl,
        processStopSettleMs: 0,
        serviceStartSettleMs: 0,
      }),
    );

    await expect(entry.install(() => {})).rejects.toThrow(/staged bundle could not replace/);
    expect(await readdir(applicationsDir)).toEqual(['KimiCU.app']);
    const infoPlist = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'Info.plist');
    expect(await readAppBundleVersion(infoPlist)).toBe('0.5.4');
  });

  it('replaces the installed app and leaves no staging entries after a successful install', async () => {
    const applicationsDir = await fakeAppBundle();
    await mkdir(path.join(applicationsDir, 'KimiCU.app.bak-1-1'), { recursive: true });
    await mkdir(path.join(applicationsDir, 'KimiCU.app.new-1-1'), { recursive: true });
    await mkdir(path.join(applicationsDir, 'KimiCU.app.bak'), { recursive: true });
    const plugins = fakePlugins([{ id: 'kimi-cu', enabled: true, state: 'ok', version: '0.5.4' }]);
    const host = fakeHostProcess([
      { match: 'service-status', code: 0, stdout: 'SMAppService status=1' },
      {
        match: 'xpc-ping',
        code: 0,
        stdout: 'permissionStatus: accessibility=true screenRecording=true',
      },
    ]);
    const { hostProcess } = await installableMacSetup(host, '#!/bin/sh\necho new\n');
    const entry = createKimiCuEntry(
      makeCtx({
        applicationsDir,
        plugins: plugins.service,
        hostProcess,
        fetchImpl: macFetchImpl,
        processStopSettleMs: 0,
        serviceStartSettleMs: 0,
      }),
    );

    await entry.install(() => {});

    const infoPlist = path.join(applicationsDir, 'KimiCU.app', 'Contents', 'Info.plist');
    expect(await readAppBundleVersion(infoPlist)).toBe('0.5.5');
    const leftovers = await readdir(applicationsDir);
    expect(leftovers.filter((entry) => /^KimiCU\.app\.(new|bak)-/.test(entry))).toEqual([]);
    expect(host.calls.some((call) => call.includes('xattr -dr com.apple.quarantine'))).toBe(true);
  });
});
