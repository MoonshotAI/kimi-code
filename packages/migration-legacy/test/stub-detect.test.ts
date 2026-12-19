import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isTuiStubOrMissing } from '../src/stub-detect.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stub-detect-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('isTuiStubOrMissing', () => {
  it('returns true when tui.toml is missing', async () => {
    expect(await isTuiStubOrMissing(join(dir, 'tui.toml'))).toBe(true);
  });

  it('returns true when content is byte-equal to default render', async () => {
    const defaultRender =
      '# ~/.kimi-code/tui.toml\n' +
      '# Terminal UI preferences for kimi-code.\n' +
      '# Agent/runtime settings stay in ~/.kimi-code/config.toml.\n' +
      '\n' +
      'theme = "auto" # "auto" | "dark" | "light"\n' +
      '\n' +
      '[editor]\n' +
      'command = "" # Empty uses $VISUAL / $EDITOR\n' +
      '\n' +
      '[notifications]\n' +
      'enabled = true # true | false\n' +
      'notification_condition = "unfocused" # "unfocused" | "always"\n';
    await writeFile(join(dir, 'tui.toml'), defaultRender, 'utf-8');
    expect(await isTuiStubOrMissing(join(dir, 'tui.toml'))).toBe(true);
  });

  it('returns true when fields semantically equal default (even after parse round-trip)', async () => {
    const reformatted =
      'theme = "auto"\n[editor]\ncommand = ""\n[notifications]\nenabled = true\nnotification_condition = "unfocused"\n';
    await writeFile(join(dir, 'tui.toml'), reformatted, 'utf-8');
    expect(await isTuiStubOrMissing(join(dir, 'tui.toml'))).toBe(true);
  });

  it('returns false when theme is changed', async () => {
    const modified =
      'theme = "dark"\n[editor]\ncommand = ""\n[notifications]\nenabled = true\nnotification_condition = "unfocused"\n';
    await writeFile(join(dir, 'tui.toml'), modified, 'utf-8');
    expect(await isTuiStubOrMissing(join(dir, 'tui.toml'))).toBe(false);
  });
});
