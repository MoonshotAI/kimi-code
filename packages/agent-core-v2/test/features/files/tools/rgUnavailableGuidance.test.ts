import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IHostFileSystem, HostFileStat } from '#/os/interface/hostFileSystem';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { ensureRgPath } from '#/os/backends/node-local/tools/rgLocator';
import { GlobTool } from '#/features/files/tools/glob/globTool';
import { GrepTool } from '#/features/files/tools/grep/grepTool';
import { stubWorkspaceContext } from '../../../session/workspaceContext/stub-workspace-context';
import { stubAgentEnvironment } from '../../../environment/stubs';
import { runNativeTool, type NativeToolRunResult } from '../../../tools/fixtures/execute-tool';

vi.mock('#/os/backends/node-local/tools/rgLocator', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('#/os/backends/node-local/tools/rgLocator')>();
  return { ...original, ensureRgPath: vi.fn() };
});

const ensureRgPathMock = vi.mocked(ensureRgPath);

const LOCAL_SHARE_BIN_RG = join(
  '/kimi-home-test',
  'bin',
  process.platform === 'win32' ? 'rg.exe' : 'rg',
);

function notImplemented(method: string): never {
  throw new Error(`not implemented: ${method}`);
}

function directoryStat(): HostFileStat {
  return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
}

function createBackend(options: {
  readonly environmentId: string;
  readonly homeDir: string;
  readonly osKind?: string;
  readonly spawn?: IHostProcessService['spawn'];
}): FakeEnvironment {
  const processService: IHostProcessService = {
    _serviceBrand: undefined,
    spawn: options.spawn ?? (() => notImplemented('spawn')),
  };
  const fs: IHostFileSystem = {
    _serviceBrand: undefined,
    readText: () => notImplemented('readText'),
    writeText: () => notImplemented('writeText'),
    appendText: () => notImplemented('appendText'),
    readBytes: () => notImplemented('readBytes'),
    readFileHead: () => notImplemented('readFileHead'),
    writeBytes: () => notImplemented('writeBytes'),
    readLines: () => notImplemented('readLines'),
    createExclusive: () => notImplemented('createExclusive'),
    stat: async () => directoryStat(),
    lstat: async () => directoryStat(),
    readdir: () => notImplemented('readdir'),
    walk: () => notImplemented('walk'),
    mkdir: () => notImplemented('mkdir'),
    remove: () => notImplemented('remove'),
    realpath: async (path: string) => path,
  };
  return Object.assign(
    new FakeEnvironment(
      { environmentId: options.environmentId, generation: 'test' },
      {
        capabilities: ['fs', 'process'],
        host: { homeDir: options.homeDir, ...(options.osKind === undefined ? {} : { osKind: options.osKind }) },
      },
    ),
    { process: processService, fs },
  );
}

const TOOLS: readonly {
  readonly name: string;
  readonly execute: (backend: FakeEnvironment) => Promise<NativeToolRunResult>;
}[] = [
  {
    name: 'GlobTool',
    execute: (backend) =>
      runNativeTool(
        new GlobTool(
          stubAgentEnvironment(backend),
          stubWorkspaceContext('/workspace'),
          noopTelemetryService,
        ),
        {
          turnId: 0,
          toolCallId: 'call_rg',
          args: { pattern: '**/*.ts' },
          signal: new AbortController().signal,
        },
      ),
  },
  {
    name: 'GrepTool',
    execute: (backend) =>
      runNativeTool(
        new GrepTool(
          stubAgentEnvironment(backend),
          stubWorkspaceContext('/workspace'),
          noopTelemetryService,
        ),
        {
          turnId: 0,
          toolCallId: 'call_rg',
          args: { pattern: 'needle' },
          signal: new AbortController().signal,
        },
      ),
  },
];

function outputOf(result: NativeToolRunResult): string {
  if (typeof result.output !== 'string') {
    throw new TypeError(`expected string output, got ${typeof result.output}`);
  }
  return result.output;
}

describe('rg-unavailable guidance', () => {
  beforeEach(() => {
    ensureRgPathMock.mockReset();
    vi.stubEnv('KIMI_CODE_HOME', '/kimi-home-test');
  });

  for (const { name, execute } of TOOLS) {
    describe(name, () => {
      it('keeps the local-binding guidance byte-identical', async () => {
        ensureRgPathMock.mockRejectedValue(new Error('boom'));
        const result = await execute(createBackend({ environmentId: 'local', homeDir: '/home/test' }));

        expect(result.isError).toBe(true);
        expect(outputOf(result)).toBe(
          'ripgrep (rg) is not available and the automatic bootstrap failed.\n' +
            '\n' +
            'Error: boom\n' +
            '\n' +
            'Fix options:\n' +
            '  macOS:   brew install ripgrep\n' +
            '  Ubuntu:  sudo apt-get install ripgrep\n' +
            '  Other:   https://github.com/BurntSushi/ripgrep#installation\n' +
            '\n' +
            `Alternatively, drop a static rg binary at ${LOCAL_SHARE_BIN_RG}`,
        );
      });

      it('keeps the remote non-OpenHarmony guidance byte-identical', async () => {
        ensureRgPathMock.mockRejectedValue(new Error('boom'));
        const result = await execute(
          createBackend({ environmentId: 'remote-linux', homeDir: '/home/remote', osKind: 'Linux' }),
        );

        expect(result.isError).toBe(true);
        expect(outputOf(result)).toBe(
          'ripgrep (rg) is not available on environment "remote-linux" and the automatic bootstrap failed.\n' +
            '\n' +
            'Error: boom\n' +
            '\n' +
            'Fix options (install on the target):\n' +
            '  macOS:   brew install ripgrep\n' +
            '  Ubuntu:  sudo apt-get install ripgrep\n' +
            '  Other:   https://github.com/BurntSushi/ripgrep#installation\n' +
            '\n' +
            'Alternatively, drop a static rg binary at /home/remote/.kimi-code/bin/rg on the target',
        );
      });

      it('shows OpenHarmony install and self-sign guidance for a local OpenHarmony host', async () => {
        ensureRgPathMock.mockRejectedValue(new Error('offline'));
        const result = await execute(
          createBackend({ environmentId: 'local', homeDir: '/home/test', osKind: 'openharmony' }),
        );

        expect(result.isError).toBe(true);
        expect(outputOf(result)).toBe(
          'ripgrep (rg) is not available and the automatic bootstrap failed.\n' +
            '\n' +
            'Error: offline\n' +
            '\n' +
            'Fix options:\n' +
            '  OpenHarmony: install the HNP package or download rg from https://atomgit.com/OpenHarmonyPCDeveloper/ohos-ripgrep\n' +
            '\n' +
            `Alternatively, drop an OpenHarmony rg binary at ${LOCAL_SHARE_BIN_RG} (unsigned binaries are self-signed automatically)`,
        );
      });

      it('requires a signed binary in the fallback guidance for a remote OpenHarmony host', async () => {
        ensureRgPathMock.mockRejectedValue(new Error('offline'));
        const result = await execute(
          createBackend({ environmentId: 'remote-ohos', homeDir: '/home/remote', osKind: 'openharmony' }),
        );

        expect(result.isError).toBe(true);
        expect(outputOf(result)).toBe(
          'ripgrep (rg) is not available on environment "remote-ohos" and the automatic bootstrap failed.\n' +
            '\n' +
            'Error: offline\n' +
            '\n' +
            'Fix options (install on the target):\n' +
            '  OpenHarmony: install the HNP package or download rg from https://atomgit.com/OpenHarmonyPCDeveloper/ohos-ripgrep\n' +
            '\n' +
            'Alternatively, drop a signed OpenHarmony rg binary at /home/remote/.kimi-code/bin/rg on the target (unsigned binaries are only self-signed locally)',
        );
      });
    });
  }
});
