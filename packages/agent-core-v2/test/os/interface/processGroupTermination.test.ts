import { PassThrough, type Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import type { IHostProcess } from '#/os/interface/hostProcess';
import { terminateProcessGroup } from '#/os/interface/processGroupTermination';

function exitedLeader(liveMembers: () => number): IHostProcess {
  return {
    _serviceBrand: undefined,
    pid: 4242,
    exitCode: 0,
    stdin: new PassThrough() as Writable,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    wait: async () => 0,
    kill: vi.fn(async () => {}),
    isProcessGroupAlive: () => true,
    countProcessGroupMembers: async () => liveMembers(),
    dispose: () => {},
  };
}

describe('terminateProcessGroup', () => {
  it('treats a group whose only members are zombies as already stopped', async () => {
    const process = exitedLeader(() => 0);

    await terminateProcessGroup(process, { selfExitGraceMs: 0, terminationGraceMs: 10_000 });

    expect(process.kill).not.toHaveBeenCalled();
  });

  it('stops after SIGTERM once no live member remains, without escalating', async () => {
    let live = 1;
    const process = exitedLeader(() => live);
    vi.mocked(process.kill).mockImplementation(async () => {
      live = 0;
    });

    await terminateProcessGroup(process, { selfExitGraceMs: 0, terminationGraceMs: 10_000 });

    expect(process.kill).toHaveBeenCalledTimes(1);
    expect(process.kill).toHaveBeenCalledWith();
  });

  it('escalates to SIGKILL while a live member outlasts the grace period', async () => {
    let live = 1;
    const process = exitedLeader(() => live);
    vi.mocked(process.kill).mockImplementation(async (signal) => {
      if (signal === 'SIGKILL') live = 0;
    });

    await terminateProcessGroup(process, { selfExitGraceMs: 0, terminationGraceMs: 100 });

    expect(vi.mocked(process.kill).mock.calls).toEqual([[], ['SIGKILL']]);
  });
});
