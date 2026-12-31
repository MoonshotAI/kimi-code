import { Readable } from 'node:stream';

import { expect, it } from 'vitest';

import { runRgWithoutDenied } from '#/features/files/tools/searchShared';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';

it('recognizes a denied name whose characters arrive in two pieces', async () => {
  const output = Buffer.from('cl\u00E9s/key\0open.txt\0');
  const middle = output.indexOf(0xc3) + 1;
  const process = {
    pid: 1,
    exitCode: 0,
    stdin: { end: () => {}, destroy: () => {}, on: () => {} },
    stdout: Readable.from([output.subarray(0, middle), output.subarray(middle)]),
    stderr: Readable.from([]),
    wait: async () => 0,
    kill: async () => {},
    dispose: () => {},
  } as unknown as IHostProcess;
  const service = { spawn: async () => process } as unknown as IHostProcessService;

  const run = await runRgWithoutDenied(service, ['rg'], new AbortController().signal, '/repo', {
    separator: '\0',
    isDenied: (path) => path === '/repo/cl\u00E9s/key',
    pathsOf: (record) => [record.replace(/\0$/, '')],
  });

  expect(run).toMatchObject({ kind: 'result', stdoutText: 'open.txt\0' });
});
