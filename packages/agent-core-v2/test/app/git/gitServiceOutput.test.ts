import { describe, expect, it } from 'bun:test';

import { GitService } from '#/app/git/gitService';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';

const DIFF_MAX_BYTES = 1_048_576;

interface Reply {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

interface FakeProcess {
  readonly service: IHostProcessService;
  readonly spawns: Array<{ command: string; args: readonly string[] }>;
  drained(): boolean;
}

function fakeProcess(reply: (command: string, args: readonly string[]) => Reply): FakeProcess {
  const spawns: Array<{ command: string; args: readonly string[] }> = [];
  const completed: boolean[] = [];

  const service = {
    spawn: async (command: string, args: readonly string[] = []): Promise<IHostProcess> => {
      spawns.push({ command, args });
      const answer = reply(command, args);
      const stdoutBytes = Buffer.from(answer.stdout ?? '', 'utf8');
      const stderrBytes = Buffer.from(answer.stderr ?? '', 'utf8');
      const index = completed.length;
      completed.push(false);
      return {
        _serviceBrand: undefined,
        pid: 1,
        exitCode: null,
        stdin: { end() {} } as never,
        stdout: (async function* () {
          for (let offset = 0; offset < stdoutBytes.length; offset += 64 * 1024) {
            yield stdoutBytes.subarray(offset, offset + 64 * 1024);
          }
          completed[index] = true;
        })() as never,
        stderr: (async function* () {
          yield stderrBytes;
        })() as never,
        wait: async () => answer.exitCode ?? 0,
        kill: async () => {},
        dispose: () => {},
      };
    },
  } as unknown as IHostProcessService;

  return {
    service,
    spawns,
    drained: () => completed.every((value) => value),
  };
}

function serviceFor(process: FakeProcess): GitService {
  const environment = { process: process.service };
  const resolver = {
    acquire: () => ({
      environment,
      track: (resource: { dispose(): unknown }) => resource,
      dispose: () => {},
    }),
  };
  return new GitService(resolver as never, new HostFileSystem(), 'remote-test');
}

describe('GitService bounded output', () => {
  it('stops collecting the diff at the byte budget and reports truncation from the read stage', async () => {
    const huge = '中'.repeat(1_200_000);
    const process = fakeProcess((_command, args) => {
      if (args.includes('--is-inside-work-tree')) return { stdout: 'true\n' };
      if (args[0] === 'status') return { stdout: ' M big.txt\n' };
      if (args[0] === 'rev-parse') return { stdout: 'deadbeef\n' };
      if (args[0] === 'diff') return { stdout: huge };
      return { stdout: '' };
    });
    const service = serviceFor(process);

    const result = await service.diff('/repo', 'big.txt', '/repo/big.txt');

    expect(result.path).toBe('big.txt');
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.diff, 'utf8')).toBeLessThanOrEqual(DIFF_MAX_BYTES);
    expect(process.drained()).toBe(true);
  });

  it('stops collecting a huge porcelain status at the byte budget', async () => {
    const records: string[] = [];
    let bytes = 0;
    while (bytes < 4 * DIFF_MAX_BYTES) {
      const record = `?? generated-file-${String(records.length).padStart(8, '0')}.txt\0`;
      records.push(record);
      bytes += record.length;
    }
    const process = fakeProcess((_command, args) => {
      if (args.includes('--is-inside-work-tree')) return { stdout: 'true\n' };
      if (args[0] === 'status') return { stdout: `## main\0${records.join('')}` };
      if (args[0] === 'rev-parse') return { stdout: 'deadbeef\n' };
      if (args[0] === 'diff') return { stdout: '1\t0\tbig.txt\n' };
      return { stdout: '' };
    });
    const service = serviceFor(process);

    const result = await service.status('/repo', { includePullRequest: false });

    expect(Object.keys(result.entries).length).toBeGreaterThan(0);
    expect(Object.keys(result.entries).length).toBeLessThan(records.length);
    expect(process.drained()).toBe(true);
  });
});

describe('GitService pull request cache', () => {
  it('evicts the oldest entry once the cache grows past its capacity', async () => {
    const process = fakeProcess((command, args) => {
      if (command === 'gh') {
        return {
          stdout: JSON.stringify({
            number: 7,
            url: 'https://github.com/acme/repo/pull/7',
            state: 'OPEN',
            isDraft: false,
          }),
        };
      }
      if (args.includes('--is-inside-work-tree')) return { stdout: 'true\n' };
      if (args[0] === 'symbolic-ref') return { stdout: 'main\n' };
      return { stdout: '' };
    });
    const service = serviceFor(process);
    const ghCalls = (): number => process.spawns.filter((spawn) => spawn.command === 'gh').length;

    for (let index = 0; index < 70; index += 1) {
      await service.pullRequest(`/repo-${String(index)}`);
    }
    expect(ghCalls()).toBe(70);

    await service.pullRequest('/repo-0');
    expect(ghCalls()).toBe(71);

    await service.pullRequest('/repo-69');
    expect(ghCalls()).toBe(71);
  });
});
