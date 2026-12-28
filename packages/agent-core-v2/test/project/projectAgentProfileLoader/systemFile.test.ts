import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_AGENT_PROFILE_NAME,
  type AgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  SYSTEM_MD_FILENAME,
  loadSystemMdProfile,
} from '#/project/projectAgentProfileLoader/internal/systemFile';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';

const hostFs = new HostFileSystem();

const BUILTIN_DEFAULT: AgentProfile = {
  name: DEFAULT_AGENT_PROFILE_NAME,
  description: 'builtin default description',
  tools: ['Read', 'Skill', 'Bash'],
  disallowedTools: ['Write'],
  renderSystemPrompt: (ctx) => ({ text: 'BUILTIN PROMPT', environment: { cwd: ctx.cwd ?? '' } }),
};

function collectWarnings(): { warnings: string[]; warn: (message: string) => void } {
  const warnings: string[] = [];
  return { warnings, warn: (message) => warnings.push(message) };
}

describe('loadSystemMdProfile', () => {
  let home: string;

  function loadProfile(
    fs: IHostFileSystem,
    builtinDefault: AgentProfile,
    warn: (message: string) => void,
  ) {
    return loadSystemMdProfile(fs, home, builtinDefault, warn);
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'system-md-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('returns undefined when SYSTEM.md does not exist', async () => {
    const { warnings, warn } = collectWarnings();
    expect(await loadProfile(hostFs, BUILTIN_DEFAULT, warn)).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it('returns undefined when SYSTEM.md is empty or whitespace-only', async () => {
    await writeFile(join(home, SYSTEM_MD_FILENAME), ' \n\n');
    const { warn } = collectWarnings();
    expect(await loadProfile(hostFs, BUILTIN_DEFAULT, warn)).toBeUndefined();
  });

  it('degrades to a warning when the file cannot be read', async () => {
    const unreadableFs = {
      realpath: async (p: string) => p,
      stat: async () => ({ isFile: true }),
      readText: async () => {
        throw new Error('disk gone');
      },
    } as unknown as IHostFileSystem;
    const { warnings, warn } = collectWarnings();

    expect(await loadProfile(unreadableFs, BUILTIN_DEFAULT, warn)).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('SYSTEM.md');
  });

  it('degrades to a warning when the SYSTEM.md type probe is denied', async () => {
    const unreadableFs = {
      realpath: async () => {
        throw new HostFsError(
          OsFsErrors.codes.OS_FS_PERMISSION_DENIED,
          'realpath failed: permission denied',
        );
      },
    } as unknown as IHostFileSystem;
    const { warnings, warn } = collectWarnings();

    expect(await loadProfile(unreadableFs, BUILTIN_DEFAULT, warn)).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('SYSTEM.md');
  });

  it('synthesizes a default-named override profile that inherits the builtin shape', async () => {
    await writeFile(join(home, SYSTEM_MD_FILENAME), 'You are a custom main agent.');
    const { warn } = collectWarnings();

    const profile = await loadProfile(hostFs, BUILTIN_DEFAULT, warn);

    expect(profile?.name).toBe(DEFAULT_AGENT_PROFILE_NAME);
    expect(profile?.override).toBe(true);
    expect(profile?.description).toBe('builtin default description');
    expect(profile?.tools).toEqual(['Read', 'Skill', 'Bash']);
    expect(profile?.disallowedTools).toEqual(['Write']);
    expect(profile?.renderSystemPrompt({}).text).toBe('You are a custom main agent.');
  });

  it('keeps retired variables literal even when context carries values', async () => {
    await writeFile(
      join(home, SYSTEM_MD_FILENAME),
      'skills=${skills} dirs=${additional_dirs_info} plugin=${plugin_sections} cwd=${cwd}',
    );
    const { warn } = collectWarnings();

    const profile = await loadProfile(hostFs, BUILTIN_DEFAULT, warn);
    const context = {
      skills: 'SKILLS',
      additionalDirsInfo: '/extra',
      pluginSections: 'PLUGIN_INSTRUCTIONS',
      cwd: '/work',
    };

    expect(profile?.renderSystemPrompt(context).text).toBe(
      'skills=${skills} dirs=${additional_dirs_info} plugin=${plugin_sections} cwd=${cwd}',
    );
  });

  it('embeds the builtin default prompt via ${base_prompt}', async () => {
    await writeFile(join(home, SYSTEM_MD_FILENAME), 'custom header\n\n${base_prompt}');
    const { warn } = collectWarnings();

    const profile = await loadProfile(hostFs, BUILTIN_DEFAULT, warn);

    expect(profile?.renderSystemPrompt({}).text).toBe('custom header\n\nBUILTIN PROMPT');
  });

  it('leaves other placeholders literal alongside ${base_prompt}', async () => {
    await writeFile(join(home, SYSTEM_MD_FILENAME), 'before ${cwd}\n${base_prompt}\nafter ${skills}');
    const { warn } = collectWarnings();

    const profile = await loadProfile(hostFs, BUILTIN_DEFAULT, warn);

    expect(profile?.renderSystemPrompt({ cwd: '/work' }).text).toBe(
      'before ${cwd}\nBUILTIN PROMPT\nafter ${skills}',
    );
  });
});
