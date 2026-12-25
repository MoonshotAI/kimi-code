import { isSshAskpassEnvironment, runSshAskpass } from '@moonshot-ai/kimi-code-sdk/ssh-askpass';

import { isExecServerArgv, runExecServerCommand } from './cli/exec-server';

if (isSshAskpassEnvironment()) {
  delete process.env['OSC7577_TOKEN'];
  void runSshAskpass().then((code) => {
    process.exitCode = code;
  });
} else if (isExecServerArgv(process.argv)) {
  delete process.env['OSC7577_TOKEN'];
  void runExecServerCommand('stdio').then((code) => {
    process.exitCode = code;
  });
} else {
  const early = globalThis as { __kimiEarly?: unknown; __kimiSlices?: [string, number][] };
  const load = async () => {
    if (early.__kimiEarly !== undefined) {
      const slices: [string, () => Promise<unknown>][] = [
        ['pi-tui', () => import('@moonshot-ai/pi-tui')],
        ['zod', () => import('zod')],
        ['account', () => import('@moonshot-ai/kimi-code-account')],
        ['agent-core session', () => import('@moonshot-ai/agent-core-v2')],
        ['klient', () => import('@moonshot-ai/klient')],
        ['sdk', () => import('@moonshot-ai/kimi-code-sdk')],
        ['tui', () => import('./tui/index')],
      ];
      const times: [string, number][] = [];
      for (const [name, slice] of slices) {
        const started = performance.now();
        await slice();
        times.push([name, performance.now() - started]);
        await new Promise((resolve) => { setImmediate(resolve); });
      }
      early.__kimiSlices = times;
    }
    const started = performance.now();
    const { main } = await import('./cli/main');
    early.__kimiSlices?.push(['cli', performance.now() - started]);
    if (process.env['PERF_SLICES'] !== undefined) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(process.env['PERF_SLICES'], `${JSON.stringify(early.__kimiSlices)}\n`);
    }
    main();
  };
  void load();
}
