import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildRegBatchCommand, createRegQuery, parseRegOutput, queryRegValue, splitRegBatchOutput, type RegBatchRunner } from '../../../src/main/system/win-registry';

describe('buildRegBatchCommand', () => {
  it('forces UTF-8 output, marks where each query starts and where the batch ends, and quotes arguments containing spaces', () => {
    expect(
      buildRegBatchCommand([
        ['query', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe', '/ve'],
        ['query', 'HKLM\\SOFTWARE\\GitForWindows', '/v', 'InstallPath'],
      ]),
    ).toBe(
      [
        'chcp 65001>nul',
        'echo #kimi-reg-0#',
        'reg.exe query "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe" /ve',
        'echo #kimi-reg-1#',
        'reg.exe query HKLM\\SOFTWARE\\GitForWindows /v InstallPath',
        'echo #kimi-reg-end#',
      ].join(' & '),
    );
  });
});

describe('splitRegBatchOutput', () => {
  it('returns the output of each query, empty for a key that is not there', () => {
    const stdout = [
      '#kimi-reg-0# ',
      '',
      'HKEY_CURRENT_USER\\SOFTWARE\\Some\\Key',
      '    (Default)    REG_SZ    C:\\Apps\\Code.exe',
      '',
      '#kimi-reg-1# ',
      '#kimi-reg-2# ',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows',
      '    InstallPath    REG_SZ    D:\\Tools\\Git',
      '#kimi-reg-end#',
      '',
    ].join('\r\n');
    const outputs = splitRegBatchOutput(stdout, 3);
    expect(outputs.map((output) => (output === undefined ? undefined : parseRegOutput(output)))).toEqual([
      'C:\\Apps\\Code.exe',
      null,
      'D:\\Tools\\Git',
    ]);
  });

  it('leaves out a query whose output was cut off and every query after it', () => {
    const stdout = ['#kimi-reg-0#', '    (Default)    REG_SZ    C:\\Apps\\Code.exe', '#kimi-reg-1#', '    InstallPath    REG_SZ    D:\\To'].join('\r\n');
    expect(splitRegBatchOutput(stdout, 3)).toEqual(['    (Default)    REG_SZ    C:\\Apps\\Code.exe', undefined, undefined]);
  });

  it('leaves out every query when the process printed nothing', () => {
    expect(splitRegBatchOutput('', 2)).toEqual([undefined, undefined]);
  });
});

describe('parseRegOutput', () => {
  it('extracts the default value from English output', () => {
    const output = [
      '',
      'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe',
      '    (Default)    REG_SZ    T:\\Microsoft VS Code\\Code.exe',
      '',
    ].join('\r\n');
    expect(parseRegOutput(output)).toBe('T:\\Microsoft VS Code\\Code.exe');
  });

  it('extracts the default value from localized output', () => {
    const output = [
      '',
      'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe',
      '    (默认)    REG_SZ    T:\\Microsoft VS Code\\Code.exe',
      '',
    ].join('\r\n');
    expect(parseRegOutput(output)).toBe('T:\\Microsoft VS Code\\Code.exe');
  });

  it('extracts a named value', () => {
    const output = [
      '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows',
      '    InstallPath    REG_SZ    D:\\Tools\\Git',
      '',
    ].join('\r\n');
    expect(parseRegOutput(output)).toBe('D:\\Tools\\Git');
  });

  it('returns null when there is no value line', () => {
    expect(parseRegOutput('\r\nHKEY_CURRENT_USER\\SOFTWARE\\None\r\n')).toBe(null);
  });
});

const FOUND = '    (Default)    REG_SZ    C:\\Apps\\Code.exe';
const MISS_TTL_MS = 5 * 60_000;

function runnerOf(...rounds: Array<string | undefined>): ReturnType<typeof vi.fn<RegBatchRunner>> {
  const run = vi.fn<RegBatchRunner>();
  for (const output of rounds) run.mockImplementationOnce(async (queries) => queries.map(() => output));
  return run;
}

describe('createRegQuery', () => {
  it('runs the queries asked for together in one process, the default value with /ve and a named value with /v', async () => {
    const run = runnerOf(FOUND);
    const query = createRegQuery(run);
    await Promise.all([query('HKCU\\Some\\Key', null), query('HKCU\\Some\\Key', 'InstallLocation'), query('HKLM\\Other', null)]);
    expect(run).toHaveBeenCalledExactlyOnceWith([
      ['query', 'HKCU\\Some\\Key', '/ve'],
      ['query', 'HKCU\\Some\\Key', '/v', 'InstallLocation'],
      ['query', 'HKLM\\Other', '/ve'],
    ]);
  });

  it('gives each query its own result from the batch', async () => {
    const run = vi.fn<RegBatchRunner>().mockResolvedValue([FOUND, '', '    InstallPath    REG_SZ    D:\\Tools\\Git']);
    const query = createRegQuery(run);
    expect(await Promise.all([query('HKCU\\A', null), query('HKCU\\Missing', null), query('HKLM\\Git', 'InstallPath')])).toEqual([
      'C:\\Apps\\Code.exe',
      null,
      'D:\\Tools\\Git',
    ]);
  });

  it('asks once when the same value is wanted twice at the same time', async () => {
    const run = runnerOf(FOUND);
    const query = createRegQuery(run);
    expect(await Promise.all([query('HKCU\\Some\\Key', null), query('HKCU\\Some\\Key', null)])).toEqual(['C:\\Apps\\Code.exe', 'C:\\Apps\\Code.exe']);
    expect(run).toHaveBeenCalledExactlyOnceWith([['query', 'HKCU\\Some\\Key', '/ve']]);
  });

  it('starts one process for every 16 queries', async () => {
    const run = vi.fn<RegBatchRunner>().mockImplementation(async (queries) => queries.map(() => ''));
    const query = createRegQuery(run);
    await Promise.all(Array.from({ length: 20 }, (_, index) => query(`HKCU\\Key${index}`, null)));
    expect(run.mock.calls.map(([queries]) => queries.length)).toEqual([16, 4]);
  });

  it('caches successful results per key and value', async () => {
    const run = runnerOf(FOUND);
    const query = createRegQuery(run);
    expect(await query('HKCU\\Some\\Key', null)).toBe('C:\\Apps\\Code.exe');
    expect(await query('HKCU\\Some\\Key', null)).toBe('C:\\Apps\\Code.exe');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('remembers a miss for five minutes without asking again', async () => {
    let time = 0;
    const run = runnerOf('', FOUND);
    const query = createRegQuery(run, { now: () => time });
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    time = MISS_TTL_MS - 1;
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    await query('HKCU\\Other', null);
    expect(run.mock.calls.map(([queries]) => queries)).toEqual([
      [['query', 'HKCU\\Some\\Key', '/ve']],
      [['query', 'HKCU\\Other', '/ve']],
    ]);
  });

  it('answers a miss older than five minutes at once and asks again in the background, so a later install is picked up', async () => {
    let time = 0;
    let finishRefresh: (outputs: Array<string | undefined>) => void = () => {};
    const run = runnerOf('');
    run.mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
    const query = createRegQuery(run, { now: () => time });
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);

    time = MISS_TTL_MS;
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    finishRefresh([FOUND]);
    await vi.waitFor(async () => expect(await query('HKCU\\Some\\Key', null)).toBe('C:\\Apps\\Code.exe'));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not remember a query that failed, so a recovered query is picked up', async () => {
    const run = runnerOf(undefined, FOUND);
    const query = createRegQuery(run);
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    expect(await query('HKCU\\Some\\Key', null)).toBe('C:\\Apps\\Code.exe');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('reads a runner that throws as a failed query', async () => {
    const run = vi.fn<RegBatchRunner>().mockRejectedValueOnce(new Error('spawn cmd.exe ENOENT'));
    run.mockImplementationOnce(async (queries) => queries.map(() => FOUND));
    const query = createRegQuery(run);
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    expect(await query('HKCU\\Some\\Key', null)).toBe('C:\\Apps\\Code.exe');
  });

  it('keeps a remembered miss for another five minutes when asking again fails', async () => {
    let time = 0;
    const run = runnerOf('', undefined, FOUND);
    const query = createRegQuery(run, { now: () => time });
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    time = MISS_TTL_MS;
    expect(await Promise.all([query('HKCU\\Some\\Key', null), query('HKCU\\Other', null)])).toEqual([null, null]);
    time = 2 * MISS_TTL_MS - 1;
    expect(await query('HKCU\\Some\\Key', null)).toBe(null);
    await query('HKCU\\Other', null);
    expect(run.mock.calls.map(([queries]) => queries)).toEqual([
      [['query', 'HKCU\\Some\\Key', '/ve']],
      [
        ['query', 'HKCU\\Some\\Key', '/ve'],
        ['query', 'HKCU\\Other', '/ve'],
      ],
      [['query', 'HKCU\\Other', '/ve']],
    ]);
  });
});

describe.runIf(process.platform === 'win32')('queryRegValue against the real registry', () => {
  let key: string;

  beforeEach(() => {
    key = `HKCU\\Software\\KimiCodeTest-${randomUUID()}`;
  });

  afterEach(() => {
    execFileSync('reg.exe', ['delete', key, '/f'], { stdio: 'ignore', windowsHide: true });
  });

  it.each([
    ['a plain key', 'GitForWindows', 'InstallPath'],
    ['a key with a space, like App Paths', 'App Paths\\Code.exe', null],
    ['a value name with a space', 'Editor', 'Install Location'],
  ])('reads %s and keeps a path with spaces and Chinese characters', async (_label, name, valueName) => {
    const installed = 'D:\\开发 工具\\Microsoft VS Code\\Code.exe';
    execFileSync('reg.exe', ['add', `${key}\\${name}`, ...(valueName === null ? ['/ve'] : ['/v', valueName]), '/t', 'REG_SZ', '/d', installed, '/f'], { stdio: 'ignore', windowsHide: true });
    expect(await queryRegValue(`${key}\\${name}`, valueName)).toBe(installed);
  });

  it('reads several values and a key that is not there in one process', async () => {
    const installed = 'D:\\开发 工具\\Git';
    execFileSync('reg.exe', ['add', `${key}\\App Paths\\Code.exe`, '/ve', '/t', 'REG_SZ', '/d', `${installed}\\Code.exe`, '/f'], { stdio: 'ignore', windowsHide: true });
    execFileSync('reg.exe', ['add', `${key}\\GitForWindows`, '/v', 'InstallPath', '/t', 'REG_SZ', '/d', installed, '/f'], { stdio: 'ignore', windowsHide: true });
    expect(
      await Promise.all([
        queryRegValue(`${key}\\App Paths\\Code.exe`, null),
        queryRegValue(`${key}\\Missing Key`, null),
        queryRegValue(`${key}\\GitForWindows`, 'InstallPath'),
      ]),
    ).toEqual([`${installed}\\Code.exe`, null, installed]);
  });
});
