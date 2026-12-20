import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse, sep } from 'node:path';

import {
  BUILTIN_SLASH_COMMANDS,
  findBuiltInSlashCommand,
  findVisibleBuiltInSlashCommand,
  getVisibleBuiltInSlashCommands,
  isSlashCommandVisible,
  parseSlashInput,
  resolveSlashCommandAvailability,
  setExperimentalFeatures,
  addDirArgumentCompletions,
  sortSlashCommands,
  swarmArgumentCompletions,
  towerArgumentCompletions,
  type BuiltinSlashCommandSpec,
  type KimiSlashCommand,
} from '#/tui/commands/index';
import { afterEach, describe, expect, it } from 'vitest';

describe('parseSlashInput', () => {
  it('parses command names and trimmed args', () => {
    expect(parseSlashInput('/help')).toEqual({ name: 'help', args: '' });
    expect(parseSlashInput('/model   kimi-k2  ')).toEqual({
      name: 'model',
      args: 'kimi-k2',
    });
  });

  it('returns null for non-commands and path-like input', () => {
    expect(parseSlashInput('hello')).toBeNull();
    expect(parseSlashInput('/')).toBeNull();
    expect(parseSlashInput('/   ')).toBeNull();
    expect(parseSlashInput('/some/path')).toBeNull();
    expect(parseSlashInput('/some/path with args')).toBeNull();
  });
});

describe('built-in slash command registry', () => {
  it('finds built-ins by name or alias', () => {
    expect(findBuiltInSlashCommand('exit')?.name).toBe('exit');
    expect(findBuiltInSlashCommand('quit')?.name).toBe('exit');
    expect(findBuiltInSlashCommand('q')?.name).toBe('exit');
    expect(findBuiltInSlashCommand('clear')?.name).toBe('new');
    expect(findBuiltInSlashCommand('bug')?.name).toBe('feedback');
    expect(findBuiltInSlashCommand('btw')?.name).toBe('btw');
    expect(findBuiltInSlashCommand('mcp')?.name).toBe('mcp');
    expect(findBuiltInSlashCommand('status')?.name).toBe('status');
    expect(findBuiltInSlashCommand('usage')?.aliases).not.toContain('status');
    expect(findBuiltInSlashCommand('unknown')).toBeUndefined();
  });

  it('marks plan clear as idle-only while normal plan toggles are always available', () => {
    const plan = findBuiltInSlashCommand('plan');
    expect(plan).toBeDefined();
    expect(resolveSlashCommandAvailability(plan!, '')).toBe('always');
    expect(resolveSlashCommandAvailability(plan!, 'on')).toBe('always');
    expect(resolveSlashCommandAvailability(plan!, 'clear')).toBe('idle-only');
  });

  it('keeps swarm mode changes and swarm tasks idle-only', () => {
    const swarm = findBuiltInSlashCommand('swarm');
    expect(swarm).toBeDefined();
    expect((swarm as BuiltinSlashCommandSpec).experimentalFlag).toBeUndefined();
    expect(resolveSlashCommandAvailability(swarm!, 'on')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(swarm!, 'off')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(swarm!, 'Ship feature X')).toBe('idle-only');
  });

  it('offers swarm subcommand argument completions', () => {
    const values = (prefix: string): string[] | null => {
      const items = swarmArgumentCompletions(prefix);
      return items === null ? null : items.map((item) => item.value);
    };

    expect(values('')).toEqual(['on', 'off']);
    expect(values('O')).toEqual(['on', 'off']);
    expect(swarmArgumentCompletions('of')).toEqual([
      { value: 'off', label: 'off', description: 'Turn swarm mode off' },
    ]);
    expect(values('on')).toBeNull();
    expect(values('off')).toBeNull();
    expect(values('Ship feature X')).toBeNull();
  });

  it('offers tower subcommand argument completions', () => {
    const values = (prefix: string): string[] | null => {
      const items = towerArgumentCompletions(prefix);
      return items === null ? null : items.map((item) => item.value);
    };

    expect(values('')).toEqual(['status', 'teardown', 'handover', 'on', 'off']);
    expect(values('T')).toEqual(['teardown']);
    expect(values('han')).toEqual(['handover']);
    expect(towerArgumentCompletions('tea')).toEqual([
      { value: 'teardown', label: 'teardown', description: 'Tear down the tower' },
    ]);
    expect(values('status')).toBeNull();
    expect(values('on')).toBeNull();
    expect(values('Ship feature X')).toBeNull();
  });

  it('offers add-dir list and directory argument completions', () => {
    const values = (prefix: string): string[] | null => {
      const items = addDirArgumentCompletions(prefix);
      return items === null ? null : items.map((item) => item.value);
    };

    expect(values('')).toEqual(['list']);
    expect(values('L')).toEqual(['list']);
    expect(values('list')).toBeNull();
    const directoryCompletions = values('/') ?? [];
    expect(directoryCompletions.length).toBeGreaterThan(0);
    expect(directoryCompletions.every((value) => value.startsWith('/') && value.endsWith('/'))).toBe(true);
    expect(directoryCompletions.some((value) => value.startsWith('/.'))).toBe(false);
    expect(values('/.')).toBeNull();
    mkdirSync(join(homedir(), 'projects'), { recursive: true });
    mkdirSync(join(homedir(), '.hidden-settings'), { recursive: true });
    const homeCompletions = values('~/') ?? [];
    expect(homeCompletions.length).toBeGreaterThan(0);
    expect(homeCompletions.every((value) => value.startsWith('~/') && value.endsWith('/'))).toBe(true);
    expect(homeCompletions.some((value) => value.startsWith('~/.'))).toBe(false);
    expect(homeCompletions.some((value) => value.startsWith('~/sers/'))).toBe(false);
  });

  it('completes add-dir directories under absolute paths written with native separators or forward slashes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-add-dir-'));
    try {
      mkdirSync(join(dir, 'alpha'));
      writeFileSync(join(dir, 'notes.md'), '');
      const slashDir = dir.replaceAll('\\', '/');
      const values = (prefix: string): string[] | null =>
        addDirArgumentCompletions(prefix)?.map((item) => item.value) ?? null;

      expect(values(`${dir}${sep}`)).toEqual([`${slashDir}/alpha/`]);
      expect(values(`${slashDir}/`)).toEqual([`${slashDir}/alpha/`]);
      expect(values(`${dir}${sep}al`)).toEqual([`${slashDir}/alpha/`]);

      const root = parse(dir).root;
      const slashRoot = root.replaceAll('\\', '/');
      const rootCompletions = values(root) ?? [];
      expect(rootCompletions.length).toBeGreaterThan(0);
      expect(rootCompletions.every((value) => value.startsWith(slashRoot) && value.endsWith('/'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults commands without explicit availability to idle-only', () => {
    const command: KimiSlashCommand = {
      name: 'example',
      aliases: [],
      description: 'Example command',
    };

    expect(resolveSlashCommandAvailability(command, '')).toBe('idle-only');
  });

  it('sorts commands by priority descending and name ascending', () => {
    const commands: KimiSlashCommand[] = [
      { name: 'zebra', aliases: [], description: 'Z', priority: 100 },
      { name: 'alpha', aliases: [], description: 'A', priority: 100 },
      { name: 'middle', aliases: [], description: 'M', priority: 50 },
      { name: 'plain', aliases: [], description: 'P' },
    ];

    expect(sortSlashCommands(commands).map((command) => command.name)).toEqual([
      'alpha',
      'zebra',
      'middle',
      'plain',
    ]);
  });

  it('registers goal with subcommand-aware availability', () => {
    const goal = findBuiltInSlashCommand('goal');
    expect(goal).toBeDefined();
    expect((goal as BuiltinSlashCommandSpec).experimentalFlag).toBeUndefined();
    expect(resolveSlashCommandAvailability(goal!, '')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'status')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'pause')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'cancel')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'next')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'next Ship feature Y')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'next manage')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'status report')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(goal!, 'pause the rollout')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(goal!, 'cancel the migration')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(goal!, 'clear')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(goal!, 'resume')).toBe('always');
    expect(resolveSlashCommandAvailability(goal!, 'Ship feature X')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(goal!, 'replace Ship feature Y')).toBe('idle-only');
  });

  it('contains the expected command names once', () => {
    const names = BUILTIN_SLASH_COMMANDS.map((command) => command.name);

    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'add-dir',
        'compact',
        'btw',
        'desktop',
        'editor',
        'exit',
        'export-debug-zip',
        'find',
        'fork',
        'help',
        'import-sessions',
        'init',
        'login',
        'logout',
        'mcp',
        'model',
        'new',
        'permission',
        'plan',
        'reload',
        'reload-tui',
        'secondary-model',
        'sessions',
        'settings',
        'status',
        'theme',
        'title',
        'tower',
        'undo',
        'usage',
        'version',
        'worktree',
        'yolo',
        'auto',
      ]),
    );
  });

  it('keeps TUI reload always available and full reload idle-only', () => {
    const reload = findBuiltInSlashCommand('reload');
    const reloadTui = findBuiltInSlashCommand('reload-tui');

    expect(reload).toBeDefined();
    expect(reloadTui).toBeDefined();
    expect(resolveSlashCommandAvailability(reload!, '')).toBe('idle-only');
    expect(resolveSlashCommandAvailability(reloadTui!, '')).toBe('always');
  });

  it('exposes secondary-model unconditionally, always available', () => {
    const command = findBuiltInSlashCommand('secondary-model');
    expect(command).toBeDefined();
    expect((command as BuiltinSlashCommandSpec).experimentalFlag).toBeUndefined();
    expect(resolveSlashCommandAvailability(command!, '')).toBe('always');
  });

  it('gates tower behind the tower experiment', () => {
    const command = findBuiltInSlashCommand('tower');
    expect(command).toBeDefined();
    expect((command as BuiltinSlashCommandSpec).experimentalFlag).toBe('tower');
  });

  it('registers worktree without an experimental flag and keeps it idle-only', () => {
    const command = findBuiltInSlashCommand('worktree');
    expect(command).toBeDefined();
    expect((command as BuiltinSlashCommandSpec).experimentalFlag).toBeUndefined();
    expect(resolveSlashCommandAvailability(command!, '')).toBe('idle-only');
  });

  it('keeps every tower subcommand always available, including objectives', () => {
    const command = findBuiltInSlashCommand('tower');
    expect(command).toBeDefined();
    expect(resolveSlashCommandAvailability(command!, '')).toBe('always');
    expect(resolveSlashCommandAvailability(command!, 'on')).toBe('always');
    expect(resolveSlashCommandAvailability(command!, 'off')).toBe('always');
    expect(resolveSlashCommandAvailability(command!, 'status')).toBe('always');
    expect(resolveSlashCommandAvailability(command!, 'teardown')).toBe('always');
    expect(resolveSlashCommandAvailability(command!, 'Ship feature X')).toBe('always');
  });

  it('registers remote-control as always available', () => {
    const command = findBuiltInSlashCommand('remote-control');
    expect(command).toBeDefined();
    expect((command as BuiltinSlashCommandSpec).experimentalFlag).toBeUndefined();
    expect(resolveSlashCommandAvailability(command!, '')).toBe('always');
  });

  describe('command visibility', () => {
    afterEach(() => {
      setExperimentalFeatures([]);
    });

    it('registers find as always available and visible only in fullscreen mode', () => {
      const command = findBuiltInSlashCommand('find');
      expect(command).toBeDefined();
      expect((command as BuiltinSlashCommandSpec).argumentHint?.en).toBe('[query]');
      expect(resolveSlashCommandAvailability(command!, '')).toBe('always');
      expect(isSlashCommandVisible(command!, 'regular')).toBe(false);
      expect(isSlashCommandVisible(command!, 'fullscreen')).toBe(true);
    });

    it('filters visible built-in commands by tuiMode and experimental flags', () => {
      expect(findVisibleBuiltInSlashCommand('find', 'regular')).toBeUndefined();
      expect(findVisibleBuiltInSlashCommand('find', 'fullscreen')?.name).toBe('find');
      expect(getVisibleBuiltInSlashCommands('regular').map((command) => command.name)).not.toContain('find');
      expect(getVisibleBuiltInSlashCommands('fullscreen').map((command) => command.name)).toContain('find');

      expect(findVisibleBuiltInSlashCommand('tower', 'fullscreen')).toBeUndefined();
      expect(getVisibleBuiltInSlashCommands('fullscreen').map((command) => command.name)).not.toContain('tower');

      setExperimentalFeatures([{ id: 'tower', enabled: true }]);
      expect(findVisibleBuiltInSlashCommand('tower', 'regular')?.name).toBe('tower');
      expect(getVisibleBuiltInSlashCommands('regular').map((command) => command.name)).toContain('tower');
    });
  });

  it('registers workspace as idle-only without an experimental flag', () => {
    const command = findBuiltInSlashCommand('workspace');
    expect(command).toBeDefined();
    expect(command?.description.en).toBe('Switch to a business or personal workspace');
    expect((command as BuiltinSlashCommandSpec).experimentalFlag).toBeUndefined();
    expect(resolveSlashCommandAvailability(command!, '')).toBe('idle-only');
  });
});
