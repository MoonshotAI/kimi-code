import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import * as zlib from 'node:zlib';

import { Command } from 'commander';
import { until } from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { registerExportCommand } from '#/cli/sub/export';
import { createKimiCodeHostIdentity } from '#/cli/host-identity';
import { createKimiHarness } from '@moonshot-ai/kimi-code-sdk';

const GLOBAL_LOG = 'logs/global/kimi-code.log';
const MAIN_WIRE = 'agents/main/wire.jsonl';
const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('exports the main wire and global log by default, and allows skipping global log', async ({ testHome, model }) => {
  const { dataDir: homeDir, workspace: workDir } = testHome;
  vi.stubEnv('KIMI_CODE_HOME', homeDir);
  vi.stubEnv('KIMI_LOG_LEVEL', 'info');
  await model.listen();
  const { alias, apiKey, modelName, maxContextSize } = FAKE_PROVIDER_DEFAULTS;
  const harness = createKimiHarness({
    homeDir,
    identity: createKimiCodeHostIdentity('0.1.1'),
  });
  try {
    await harness.setConfig({
      providers: { [alias]: { type: 'openai', baseUrl: model.baseUrl, apiKey } },
      models: { [alias]: { provider: alias, model: modelName, maxContextSize } },
      defaultModel: alias,
    });
    const session = await harness.createSession({
      id: 'ses_cli_logging_export',
      workDir,
      model: alias,
    });

    await until('the active global log to contain diagnostics', async () => (await stat(join(homeDir, 'logs', 'kimi-code.log'))).size > 0);
    const defaultZip = join(workDir, 'default.zip');
    await runKimiExport([session.id, '-o', defaultZip]);
    const defaultEntries = readZipEntries(await readFile(defaultZip));
    expect(defaultEntries.has(MAIN_WIRE)).toBe(true);
    expect(defaultEntries.has(GLOBAL_LOG)).toBe(true);
    expect(defaultEntries.get(GLOBAL_LOG)!.toString('utf-8').length).toBeGreaterThan(0);
    const defaultManifest = JSON.parse(
      defaultEntries.get('manifest.json')!.toString('utf-8'),
    ) as Record<string, unknown>;
    expect(defaultManifest['globalLogPath']).toBe(GLOBAL_LOG);

    const noGlobalZip = join(workDir, 'no-global.zip');
    await runKimiExport([session.id, '-o', noGlobalZip, '--no-include-global-log']);
    const noGlobalEntries = readZipEntries(await readFile(noGlobalZip));
    expect(noGlobalEntries.has(GLOBAL_LOG)).toBe(false);
    const noGlobalManifest = JSON.parse(
      noGlobalEntries.get('manifest.json')!.toString('utf-8'),
    ) as Record<string, unknown>;
    expect(noGlobalManifest['globalLogPath']).toBeUndefined();
  } finally {
    await harness.close();
  }
}, 15_000);

async function runKimiExport(args: string[]): Promise<void> {
  const program = new Command('kimi');
  const stdout: string[] = [];
  const stderr: string[] = [];
  registerExportCommand(program, {
    stdout: {
      write: (chunk) => {
        stdout.push(chunk);
        return true;
      },
    },
    stderr: {
      write: (chunk) => {
        stderr.push(chunk);
        return true;
      },
    },
    exit: (code: number): never => {
      throw new Error(`kimi export exited ${code}: ${stderr.join('')}`);
    },
  });
  await program.parseAsync(['node', 'kimi', 'export', ...args]);
}

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('zip eocd not found');
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('bad cd entry');
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const fnameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfhOffset = buf.readUInt32LE(pos + 42);
    const filename = buf.toString('utf8', pos + 46, pos + 46 + fnameLen);
    if (buf.readUInt32LE(lfhOffset) !== 0x04034b50) throw new Error('bad lfh');
    const lfhFnameLen = buf.readUInt16LE(lfhOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lfhFnameLen + lfhExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? compressed : method === 8 ? zlib.inflateRawSync(compressed) : null;
    if (data === null) throw new Error('unsupported compression');
    entries.set(filename, data);
    pos += 46 + fnameLen + extraLen + commentLen;
  }
  return entries;
}
