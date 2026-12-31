import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { encodeWorkDirKey } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATE_HEADLESS_EXIT, runHeadlessMigrate } from '#/migration/run-headless';

let home: string;
let target: string;
let lines: string[];

const write = (line: string): void => {
  lines.push(line);
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'migrate-headless-home-'));
  target = await mkdtemp(join(tmpdir(), 'migrate-headless-target-'));
  lines = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(target, { recursive: true, force: true });
});

function sourceHome(): string {
  return join(home, '.kimi');
}

async function writeLegacyConfig(): Promise<void> {
  await mkdir(sourceHome(), { recursive: true });
  await writeFile(join(sourceHome(), 'config.toml'), 'default_thinking = true\n', 'utf-8');
}

async function writeRealSession(workdir: string, uuid: string): Promise<void> {
  await mkdir(workdir, { recursive: true });
  const bucket = createHash('md5').update(workdir).digest('hex');
  const sessionDir = join(sourceHome(), 'sessions', bucket, uuid);
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    join(sourceHome(), 'kimi.json'),
    JSON.stringify({ work_dirs: [{ path: workdir, kaos: 'local', last_session_id: uuid }] }),
    'utf-8',
  );
  await writeFile(
    join(sessionDir, 'context.jsonl'),
    '{"role":"_system_prompt","content":"hi"}\n{"role":"user","content":"hello"}\n',
    'utf-8',
  );
}

describe('runHeadlessMigrate', () => {
  it('reports nothing to migrate for an empty source', async () => {
    await mkdir(sourceHome(), { recursive: true });
    const code = await runHeadlessMigrate(
      { configOnly: false },
      { env: {}, userHome: home, targetHome: target, write },
    );
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.success);
    expect(lines.join('\n')).toContain('nothing to migrate');
  });

  it('refuses when source and target are the same directory', async () => {
    const code = await runHeadlessMigrate(
      { configOnly: false },
      { env: {}, userHome: home, targetHome: sourceHome(), write },
    );
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.error);
    expect(lines.join('\n')).toContain('refusing to migrate');
  });

  it('migrates config and sessions, writes the report and the completion marker', async () => {
    await writeLegacyConfig();
    await writeRealSession(join(home, 'proj'), '11111111-aaaa-4bbb-8ccc-111111111111');
    const code = await runHeadlessMigrate(
      { configOnly: false },
      { env: {}, userHome: home, targetHome: target, write },
    );
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.success);
    const out = lines.join('\n');
    expect(out).toContain('detected: 1 sessions');
    expect(out).toContain('step: config done');
    expect(out).toContain('sessions: translating 1/1');
    expect(out).toContain('migrated=1');
    expect(out).toContain('result: complete');
    const report = JSON.parse(await readFile(join(target, 'migration-report.json'), 'utf-8'));
    expect(report.summary.sessions.sessionsMigrated).toBe(1);
    expect(report.summary.config.migrated).toBe(true);
    const marker = JSON.parse(
      await readFile(join(sourceHome(), '.migrated-to-kimi-code'), 'utf-8'),
    );
    expect(marker.target_path).toBe(target);
  });

  it('skips sessions in config-only mode', async () => {
    await writeLegacyConfig();
    await writeRealSession(join(home, 'proj'), '11111111-aaaa-4bbb-8ccc-111111111111');
    const code = await runHeadlessMigrate(
      { configOnly: true },
      { env: {}, userHome: home, targetHome: target, write },
    );
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.success);
    expect(lines.join('\n')).toContain('scope: config-only');
    const report = JSON.parse(await readFile(join(target, 'migration-report.json'), 'utf-8'));
    expect(report.summary.sessions.scope).toBe('config-only');
    expect(report.summary.sessions.sessionsMigrated).toBe(0);
    expect(report.summary.config.migrated).toBe(true);
  });

  it('exits incomplete and writes no marker when a session fails', async () => {
    await writeLegacyConfig();
    const workdir = join(home, 'proj');
    await writeRealSession(workdir, '11111111-aaaa-4bbb-8ccc-111111111111');
    const bucket = createHash('md5').update(workdir).digest('hex');
    await writeFile(
      join(sourceHome(), 'sessions', bucket, '11111111-aaaa-4bbb-8ccc-111111111111', 'context.jsonl'),
      '"broken\x00line\nnot json at all\n',
      'utf-8',
    );
    const code = await runHeadlessMigrate(
      { configOnly: false },
      { env: {}, userHome: home, targetHome: target, write },
    );
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.incomplete);
    const out = lines.join('\n');
    expect(out).toContain('failed=');
    expect(out).toContain('result: incomplete');
    await expect(
      readFile(join(sourceHome(), '.migrated-to-kimi-code'), 'utf-8'),
    ).rejects.toThrow();
  });

  it('honors KIMI_SHARE_DIR as the source and keeps skills on the default home', async () => {
    const shareDir = join(home, 'share');
    await mkdir(join(shareDir), { recursive: true });
    await writeFile(join(shareDir, 'config.toml'), 'default_thinking = true\n', 'utf-8');
    await mkdir(join(sourceHome(), 'skills', 'mine'), { recursive: true });
    await writeFile(join(sourceHome(), 'skills', 'mine', 'SKILL.md'), '# skill', 'utf-8');
    const code = await runHeadlessMigrate(
      { configOnly: false },
      { env: { KIMI_SHARE_DIR: shareDir }, userHome: home, targetHome: target, write },
    );
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.success);
    const out = lines.join('\n');
    expect(out).toContain(`source: ${shareDir} (KIMI_SHARE_DIR)`);
    expect(out).toContain('skills: copied=1');
    const report = JSON.parse(await readFile(join(target, 'migration-report.json'), 'utf-8'));
    expect(report.summary.config.migrated).toBe(true);
  });

  it('names everything the user has to finish by hand and reports an incomplete migration', async () => {
    const workdir = join(home, 'proj');
    const uuid = '11111111-aaaa-4bbb-8ccc-111111111111';
    await writeRealSession(workdir, uuid);
    const bucket = join(sourceHome(), 'sessions', createHash('md5').update(workdir).digest('hex'));
    const lost = join(bucket, '22222222-aaaa-4bbb-8ccc-222222222222');
    await mkdir(lost);
    await writeFile(join(lost, 'state.json'), '{"custom_title":"Lost"}');
    await writeFile(
      join(sourceHome(), 'config.toml'),
      `theme = "dark"
[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.example.test/v1"
[providers."managed:kimi-code".oauth]
storage = "file"
key = "oauth/kimi-code"
[models.k2]
provider = "managed:kimi-code"
model = "k2"
max_context_size = 1000
`,
    );
    await writeFile(
      join(sourceHome(), 'mcp.json'),
      '{"mcpServers":{"tracker":{"url":"https://example.test/mcp","auth":"oauth"}}}',
    );
    await mkdir(join(sourceHome(), 'plugins', 'notes'), { recursive: true });
    await mkdir(join(sourceHome(), 'plans'));
    await writeFile(join(sourceHome(), 'plans', 'ship.md'), '# Ship');
    await writeFile(join(target, 'config.toml'), 'not toml =');
    await writeFile(join(target, 'tui.toml'), 'theme = "light"\n');
    const occupied = join(target, 'sessions', encodeWorkDirKey(workdir), `ses_${uuid}`);
    await mkdir(join(occupied, 'agents', 'main'), { recursive: true });
    await writeFile(join(occupied, 'state.json'), '{"title":"Mine"}');

    const code = await runHeadlessMigrate(
      { configOnly: false },
      { env: {}, userHome: home, targetHome: target, write },
    );

    const shown = lines.map((line) => line.replace(/^\[kimi-migrate \d\d:\d\d:\d\d\] /, ''));
    const unreadable = 'Legacy session could not be inspected because its context is missing or unreadable.';
    expect(shown).toEqual(expect.arrayContaining([
      `  unreadable: ${lost} — ${unreadable}`,
      'oauth logins requiring re-login after migration: kimi-code',
      'MCP servers requiring re-authentication: tracker',
      'kimi-cli plugins (not migrated): notes',
      'config: live config.toml unparseable — migrated copy at config.migrated-from-kimi-cli.toml (1 providers, 1 models, 0 hooks)',
      'config: tui.toml conflicted — migrated copy at tui.migrated-from-kimi-cli.toml',
      `  failed: ${lost} — ${unreadable}`,
      `  conflict: ${join(bucket, uuid)} — target occupied: ${occupied}`,
      'notice: run /login for: kimi-code',
      'notice: re-authenticate MCP servers: tracker',
      expect.stringMatching(/^notice: Your existing config\.toml could not be parsed; .*config\.migrated-from-kimi-cli\.toml/),
      expect.stringMatching(/^notice: Your existing tui\.toml had user modifications; .*tui\.migrated-from-kimi-cli\.toml/),
      expect.stringContaining(`notice: 1 plan file(s) copied to ${join(target, 'plans')}`),
      'result: incomplete — no completion marker; the next launch will offer migration again',
    ]));
    await expect(readFile(join(target, 'config.toml'), 'utf-8')).resolves.toBe('not toml =');
    await expect(readFile(join(target, 'config.migrated-from-kimi-cli.toml'), 'utf-8')).resolves.toContain('[models.k2]');
    await expect(readFile(join(target, 'tui.toml'), 'utf-8')).resolves.toBe('theme = "light"\n');
    await expect(readFile(join(target, 'tui.migrated-from-kimi-cli.toml'), 'utf-8')).resolves.toContain('theme = "dark"');
    await expect(readFile(join(target, 'plans', 'ship.md'), 'utf-8')).resolves.toBe('# Ship');
    await expect(readFile(join(occupied, 'state.json'), 'utf-8')).resolves.toBe('{"title":"Mine"}');
    await expect(readFile(join(sourceHome(), '.migrated-to-kimi-code'), 'utf-8')).rejects.toThrow();
    expect(code).toBe(MIGRATE_HEADLESS_EXIT.incomplete);
  });

  it('reports a crash as an error and leaves no completion marker', async () => {
    await writeLegacyConfig();
    const file = join(home, 'file');
    await writeFile(file, '');

    const code = await runHeadlessMigrate(
      { configOnly: true },
      { env: {}, userHome: home, targetHome: join(file, 'kimi'), write },
    );

    expect(code).toBe(MIGRATE_HEADLESS_EXIT.error);
    expect(lines.at(-1)).toMatch(/ error: migration crashed: E[A-Z]+: /);
    await expect(readFile(join(sourceHome(), '.migrated-to-kimi-code'), 'utf-8')).rejects.toThrow();
  });
});
