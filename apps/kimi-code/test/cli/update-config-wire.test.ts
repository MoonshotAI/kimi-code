import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  kimiCliCommand,
  kimiCliEnv,
  mergeKimiConfig,
  TestProcess,
  type ProcessExit,
  writeKimiConfig,
} from '@moonshot-ai/testkit/fixtures';
import {
  bash,
  edit,
  fakeModelConfig,
  read,
  say,
  skill,
  type ModelRequest,
} from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';
import { parse as parseToml } from 'smol-toml';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

const PROVIDER_SECRET = 'sk-wire-live-provider-112233445566';
const OTHER_SECRET = 'sk-wire-live-other-998877665544';
const HEADER_SECRET = 'hdr-wire-live-secret-AABBCCDD';
const ALL_SECRETS = [PROVIDER_SECRET, OTHER_SECRET, HEADER_SECRET];

function shq(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function extractPrintedCommand(request: ModelRequest, label: string): string {
  const pattern = new RegExp(`^${label}:\\s+(.+)$`, 'm');
  for (const message of request.view.messages.toReversed()) {
    if (message.role !== 'tool') continue;
    const match = pattern.exec(message.text);
    if (match !== null) return match[1]!.trim();
  }
  throw new Error(`Missing ${label} line in conversation tool outputs`);
}

async function exitOf(cli: TestProcess): Promise<ProcessExit> {
  const exit = await cli.closed;
  expect(await cli.networkViolations()).toEqual([]);
  return exit;
}

test(
  'update-config keeps plaintext secrets out of every model HTTP request body while applying edits locally',
  { timeout: 120_000 },
  async ({ model, testHome }) => {
    const cmd = kimiCliCommand('source');
    const binDir = join(testHome.root, 'wrapper-bin');
    await mkdir(binDir, { recursive: true });
    const wrapperPath = join(binDir, process.platform === 'win32' ? 'kimi.cmd' : 'kimi');
    const tsconfigDev = cmd.env?.['TSX_TSCONFIG_PATH'] ?? '';
    const importArgs = (cmd.imports ?? []).flatMap((specifier) => ['--import', shq(specifier)]).join(' ');
    const wrapperBody =
      process.platform === 'win32'
        ? `@echo off\r\nset "TSX_TSCONFIG_PATH=${tsconfigDev}"\r\n"${process.execPath}" ${importArgs.replaceAll("'", '"')} ${shq(cmd.entry).replaceAll("'", '"')} %*\r\n`
        : `#!/bin/sh\nexport TSX_TSCONFIG_PATH=${shq(tsconfigDev)}\nexec ${shq(process.execPath)} ${importArgs} ${shq(cmd.entry)} "$@"\n`;
    await writeFile(wrapperPath, wrapperBody, 'utf-8');
    await chmod(wrapperPath, 0o755);

    await model.listen();
    const base = fakeModelConfig(model, { apiKey: PROVIDER_SECRET, capabilities: ['tool_use'] });
    await writeKimiConfig(
      testHome.dataDir,
      mergeKimiConfig(base, {
        defaultPermissionMode: 'yolo',
        providers: {
          other: {
            type: 'openai',
            baseUrl: 'https://other.example.com/v1',
            apiKey: OTHER_SECRET,
            customHeaders: { 'X-Api-Key': HEADER_SECRET },
          },
          envref: {
            type: 'openai',
            baseUrl: 'https://envref.example.com/v1',
            extra: { api_key_env: 'OTHER_PROVIDER_ENV_KEY' },
          },
        },
        loopControl: { max_steps_per_turn: 50 },
      }),
    );
    await chmod(join(testHome.dataDir, 'config.toml'), 0o600);
    const originalConfig = await readFile(join(testHome.dataDir, 'config.toml'), 'utf-8');
    const candidate = join(testHome.dataDir, 'config-new.toml');

    model.script(
      skill('update-config'),
      bash({ command: 'kimi config draft config', timeout: 120_000 }),
      read(candidate),
      edit({ path: candidate, old_string: 'max_steps_per_turn = 50', new_string: 'max_steps_per_turn = 120' }),
      () =>
        edit({
          path: candidate,
          old_string: 'base_url = "https://other.example.com/v1"',
          new_string: 'base_url = "https://other.example.com/v1"\n# kept next to secret block',
        }),
      (request: ModelRequest) =>
        bash({ command: extractPrintedCommand(request, 'Validate'), timeout: 120_000 }),
      (request: ModelRequest) =>
        bash({ command: extractPrintedCommand(request, 'Apply'), timeout: 120_000 }),
      say('WIRE_MASK_OK'),
    );

    const cli = TestProcess.start({
      label: 'kimi -p update-config wire',
      command: cmd,
      args: ['-p', 'Use the update-config skill to change loop_control.max_steps_per_turn to 120 while keeping every API key unchanged.'],
      cwd: testHome.workspace,
      env: kimiCliEnv(testHome, { PATH: `${binDir}:${process.env['PATH'] ?? ''}` }),
      logDir: testHome.root,
      stdin: false,
      fetchStubs: [],
    });
    onTestFinished(async () => {
      await cli.forceKill();
    });

    const exit = await exitOf(cli);
    expect(exit.code, cli.stderrTail()).toBe(0);
    expect(cli.stdoutTail()).toContain('WIRE_MASK_OK');

    const requests = model.requests();
    expect(requests.length).toBeGreaterThanOrEqual(8);
    for (const req of requests) {
      for (const secret of ALL_SECRETS) {
        expect(req.rawBody).not.toContain(secret);
      }
    }
    const mainRequests = requests.filter((req) => req.lane === 'main');
    expect(mainRequests.length).toBeGreaterThanOrEqual(8);
    for (const req of mainRequests) {
      expect(req.authorization ?? '').toContain(PROVIDER_SECRET);
    }
    expect(mainRequests.some((req) => req.rawBody.includes('__KIMI_SECRET_'))).toBe(true);
    expect(mainRequests.some((req) => req.rawBody.includes('kimi config draft'))).toBe(true);
    expect(model.problems()).toEqual([]);

    const finalText = await readFile(join(testHome.dataDir, 'config.toml'), 'utf-8');
    const finalParsed = parseToml(finalText) as {
      loop_control: { max_steps_per_turn: number };
      providers: Record<string, Record<string, unknown>>;
    };
    expect(finalParsed.loop_control.max_steps_per_turn).toBe(120);
    expect(finalParsed.providers['testkit']!['api_key']).toBe(PROVIDER_SECRET);
    expect(finalParsed.providers['other']!['api_key']).toBe(OTHER_SECRET);
    expect((finalParsed.providers['other']!['custom_headers'] as Record<string, string>)['X-Api-Key']).toBe(HEADER_SECRET);
    expect(finalParsed.providers['envref']!['api_key_env']).toBe('OTHER_PROVIDER_ENV_KEY');
    expect(finalText).toContain('# kept next to secret block');

    const entries = await readdir(testHome.dataDir);
    const backups = entries.filter((name) => name.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(testHome.dataDir, backups[0]!), 'utf-8')).toBe(originalConfig);
    expect(entries).not.toContain('config-new.toml');
    expect(entries).not.toContain('config-new.toml.mask.json');
  },
);
