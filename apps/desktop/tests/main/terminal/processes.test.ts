import { describe, expect, it, vi } from 'vitest';
import type * as ChildProcessModule from 'node:child_process';
import {
  descendantsOf,
  parseUnixProcessMemory,
  parseUnixProcesses,
  parseWindowsProcesses,
  readUnixProcessMemory,
  terminalActivityOf,
} from '../../../src/main/terminal/processes';

const execFileMock = vi.hoisted(() => ({ stdout: '', childPid: 0 }));

vi.mock('node:child_process', async (importOriginal) => {
  const { promisify: customKey } = await import('node:util');
  const execFile = Object.assign(vi.fn(), {
    [customKey.custom]: () => Object.assign(Promise.resolve({ stdout: execFileMock.stdout, stderr: '' }), {
      child: { pid: execFileMock.childPid },
    }),
  });
  return { ...(await importOriginal<typeof ChildProcessModule>()), execFile };
});

const terminal = { id: 'term', pid: 10, shell: 'zsh', cwd: '/work' };

describe('terminal process inspection', () => {
  it('distinguishes idle shells from foreground pipelines and background jobs', () => {
    const idle = parseUnixProcesses('10 1 10 10 Ss /bin/zsh\n99 1 99 99 S /bin/sleep');
    expect(terminalActivityOf(terminal, idle).state).toBe('idle');
    const running = parseUnixProcesses('10 1 10 20 Ss /bin/zsh\n20 10 20 20 S node\n21 10 20 20 S tee\n30 10 30 20 S sleep\n31 30 30 20 Z defunct');
    const activity = terminalActivityOf(terminal, running);
    expect(activity.state).toBe('busy');
    expect(activity.binary).toBe('tee');
    expect(activity.processes.map(process => process.binary)).toEqual(['node', 'tee', 'sleep']);
    const background = parseUnixProcesses('10 1 10 10 Ss /bin/zsh\n20 10 20 10 S sleep');
    expect(terminalActivityOf(terminal, background)).toMatchObject({ state: 'busy', binary: 'zsh' });
  });

  it('detects exec replacement and reports unavailable process information conservatively', () => {
    expect(terminalActivityOf(terminal, parseUnixProcesses('10 1 10 10 S python3'))).toMatchObject({ state: 'busy', binary: 'python3' });
    expect(terminalActivityOf(terminal, null).state).toBe('unknown');
    expect(terminalActivityOf(terminal, []).state).toBe('unknown');
  });

  it('reads parenthesised accounting names as the plain binary name', () => {
    expect(terminalActivityOf(terminal, parseUnixProcesses('10 1 10 10 Ss (zsh)'))).toMatchObject({ state: 'idle', binary: 'zsh' });
    expect(terminalActivityOf(terminal, parseUnixProcesses('10 1 10 20 Ss -zsh\n20 10 20 20 S (zsh)'))).toMatchObject({ binary: 'zsh' });
  });

  it('parses Windows descendants while excluding the console host', () => {
    const processes = parseWindowsProcesses(JSON.stringify([
      { ProcessId: 10, ParentProcessId: 1, Name: 'pwsh.exe' },
      { ProcessId: 20, ParentProcessId: 10, Name: 'node.exe' },
      { ProcessId: 21, ParentProcessId: 10, Name: 'conhost.exe' },
    ]));
    expect(terminalActivityOf({ ...terminal, shell: 'pwsh' }, processes)).toMatchObject({
      state: 'busy', binary: 'node', processes: [{ pid: 20, binary: 'node' }],
    });
  });
});

describe('process memory inspection', () => {
  it('reads RSS in bytes and drops zombies', () => {
    expect(parseUnixProcessMemory('  42     1 Ss   2048 node\n43 42 Z 0 defunct\n44 42 S+ 512 /usr/bin/python3')).toEqual([
      { pid: 42, ppid: 1, rssBytes: 2048 * 1024, binary: 'node' },
      { pid: 44, ppid: 42, rssBytes: 512 * 1024, binary: 'python3' },
    ]);
  });

  it('keeps only the executable name when a process rewrote its title with arguments', () => {
    const entries = parseUnixProcessMemory([
      '50 1 S 100 npm exec @scope/mcp-server --token=SECRET',
      '51 1 S 100 node /Users/me/secret-project/server.js',
      '52 1 S 100 (zsh)',
    ].join('\n'));
    expect(entries.map(entry => entry.binary)).toEqual(['npm', 'node', 'zsh']);
    expect(JSON.stringify(entries)).not.toMatch(/SECRET|secret-project|scope/);
  });

  it('leaves the ps process that took the sample out of the result', async () => {
    execFileMock.stdout = '10 1 S 100 node\n77 10 R 20 ps';
    execFileMock.childPid = 77;
    expect(await readUnixProcessMemory()).toEqual([{ pid: 10, ppid: 1, rssBytes: 100 * 1024, binary: 'node' }]);
  });

  it('walks every generation below the root once, ignoring unrelated processes and cycles', () => {
    const entries = [
      { pid: 1, ppid: 0 },
      { pid: 10, ppid: 1 },
      { pid: 20, ppid: 10 },
      { pid: 30, ppid: 20 },
      { pid: 31, ppid: 20 },
      { pid: 40, ppid: 1 },
      { pid: 50, ppid: 51 },
      { pid: 51, ppid: 50 },
    ];
    expect(descendantsOf(entries, 10).map(entry => entry.pid)).toEqual([20, 30, 31]);
    expect(descendantsOf(entries, 50).map(entry => entry.pid)).toEqual([51]);
    expect(descendantsOf(entries, 99)).toEqual([]);
  });
});
