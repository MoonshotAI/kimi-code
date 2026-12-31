import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { afterEach, describe, expect, it } from 'vitest';

import { setLocale } from '#/tui/i18n';

import { KEY, openCommandTerminal, openConversation, writeFiles, type CommandTerminal } from './command-terminal';

const services = useKimiServices();

const NOTES_PLUGIN = {
  'notes/kimi.plugin.json': JSON.stringify({
    name: 'notes',
    version: '1.0.0',
    description: 'Keeps notes',
    skills: './skills/',
    commands: './commands/',
    sessionStart: { skill: 'note-taking' },
    skillInstructions: 'Always write notes in English.',
    interface: {
      displayName: 'Team Notes',
      shortDescription: 'Keeps the notes of a team',
      developerName: 'Example Inc.',
      websiteURL: 'https://notes.example',
    },
    keywords: ['notes', 'team'],
    mcpServers: {
      search: { command: 'node', args: ['search.mjs', '--fast'], env: { NOTES_KEY: 'secret-value' } },
      sync: { url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'secret-value' } },
    },
    apps: {},
  }),
  'notes/.kimi-plugin/plugin.json': JSON.stringify({ name: 'old-notes' }),
  'notes/commands/add.md': 'Write down $ARGUMENTS.\n',
  'notes/skills/note-taking/SKILL.md': '---\nname: note-taking\ndescription: Takes notes\n---\n\nTake a note.\n',
};

async function terminalWithNotes(): Promise<CommandTerminal> {
  const terminal = await openCommandTerminal();
  await writeFiles(terminal.home.workspace, NOTES_PLUGIN);
  terminal.enter('/plugins install ./notes');
  await terminal.answer('notes', KEY.down, KEY.enter);
  await terminal.shows('Install finished');
  return terminal;
}

afterEach(() => {
  setLocale('en');
});

describe('/plugins', () => {
  it('installs a plugin from a folder, shows what it brings, and switches it off and on', async () => {
    const terminal = await terminalWithNotes();
    await terminal.shows(
      'Install finished',
      'Installed Team Notes 1.0.0 from local-path (notes). Declares 2 MCP servers; enabled by default and configurable from /plugins.',
    );

    terminal.enter('/plugins list');
    await terminal.shows('Plugins (1)', 'Team Notes (notes) 1.0.0 [local-path] [third-party] | enabled', 'skills: 1 | 2/2 mcp');
    terminal.enter('/plugins info notes');
    await terminal.shows(
      'Session start: note-taking',
      'Skill instructions: present',
      'Skills (1):',
      'MCP servers (2/2 enabled):',
      'command: node search.mjs --fast',
      'env: NOTES_KEY',
      'url: http://127.0.0.1:9/mcp',
      'headers: Authorization',
      'Shadowed: ',
      'Keeps the notes of a team',
      'by Example Inc.',
      'https://notes.example',
      'Keywords: notes, team',
      '"apps" is present but not supported by Kimi plugins',
    );
    expect(terminal.screen()).not.toContain('secret-value');

    terminal.enter('/plugins mcp disable notes sync');
    await terminal.shows('Disabled MCP server sync for notes.');
    terminal.enter('/plugins disable notes');
    await terminal.shows('Disabled notes.');
    expect(await terminal.harness.listPlugins()).toMatchObject([{ id: 'notes', enabled: false, enabledMcpServerCount: 1 }]);
    terminal.enter('/plugins enable notes');
    await terminal.shows('Enabled notes. Some MCP servers are disabled; re-enable with /plugins mcp enable notes <server>.');
    expect(terminal.screen()).not.toContain('Run /reload or /new to apply');
    expect(await terminal.harness.listPlugins()).toMatchObject([{ id: 'notes', enabled: true, enabledMcpServerCount: 1 }]);

    terminal.enter('/reload');
    await terminal.shows('config.toml reloaded');
    terminal.enter('/notes:add milk');
    await terminal.shows('LLM not set, send "/login" to login');
    expect(terminal.session).toBeUndefined();
  });

  it('removes a plugin only after a yes, and says what to type when a command makes no sense', async () => {
    const terminal = await terminalWithNotes();
    terminal.enter('/plugins remove notes');
    await terminal.answer('Remove Team Notes (notes)?', KEY.escape);
    await terminal.shows('Remove cancelled: notes.');
    expect(await terminal.harness.listPlugins()).toMatchObject([{ id: 'notes' }]);
    terminal.enter('/plugins remove notes');
    await terminal.answer('Remove Team Notes (notes)?', KEY.down, KEY.enter);
    await terminal.shows('Removed notes.');
    expect(await terminal.harness.listPlugins()).toEqual([]);

    terminal.enter('/plugins list');
    await terminal.shows('Plugins (0)', 'No plugins installed.', 'Run /plugins to install one.');
    const answers = {
      '/plugins remove': 'Usage: /plugins remove <id>',
      '/plugins mcp enable notes': 'Usage: /plugins mcp enable|disable <id> <server>',
      '/plugins mcp restart notes sync': 'Usage: /plugins mcp enable|disable <id> <server>',
      '/plugins update': 'Unknown /plugins action: update. Run /plugins to choose interactively.',
      '/plugins info notes': '/plugins info failed: Plugin "notes" is not installed',
      '/plugins enable notes': '/plugins enable failed: Plugin "notes" is not installed',
      '/plugins install ./nowhere': 'Install failed: ',
    };
    for (const [typed, message] of Object.entries(answers)) {
      terminal.state.transcriptContainer.clear();
      terminal.enter(typed);
      if (typed.includes('install')) await terminal.answer('nowhere', KEY.down, KEY.enter);
      await terminal.shows(message);
    }
    await terminal.shows('/plugins install failed: ');
  });

  it('manages the installed plugins from the panel', async () => {
    const terminal = await terminalWithNotes();
    terminal.enter('/plugins');
    await terminal.answer('MCP 2/2', 'm');
    await terminal.answer('MCP servers · Team Notes', KEY.down, ' ');
    await terminal.opens('MCP servers · Team Notes');
    expect(terminal.dialog()).not.toContain('run /reload or /new to apply');
    await terminal.answer('MCP servers (1/2 enabled)', KEY.escape);
    await terminal.answer('MCP 1/2', 'r');
    await terminal.shows('Reload: +0 -0');
    await terminal.opens('Team Notes');
    await terminal.answer('Team Notes', 'd');
    await terminal.answer('Remove Team Notes (notes)?', KEY.escape);
    await terminal.shows('Remove cancelled: notes.');
    await terminal.answer('MCP 1/2', 'i');
    await terminal.shows('MCP servers (1/2 enabled):', 'sync disabled');
    expect(terminal.dialog()).toBe('');

    terminal.enter('/plugins');
    await terminal.answer('MCP 1/2', 'd');
    await terminal.answer('Remove Team Notes (notes)?', KEY.down, KEY.enter);
    await terminal.shows('Removed notes.');
    await terminal.opens('Installed');
    expect(terminal.dialog()).not.toContain('Team Notes');
    await terminal.answer('Installed', KEY.escape);
    expect(terminal.dialog()).toBe('');
    expect(await terminal.harness.listPlugins()).toEqual([]);
  });

  it('updates a plugin from a marketplace file, and says where it comes from now when the source changes', async () => {
    const terminal = await terminalWithNotes();
    await writeFiles(terminal.home.workspace, {
      'market.json': JSON.stringify({
        version: '2',
        plugins: [{ id: 'notes', displayName: 'Team Notes', version: '2.0.0', source: './newer-notes' }],
      }),
      'newer-notes/kimi.plugin.json': JSON.stringify({ name: 'notes', version: '2.0.0', interface: { displayName: 'Team Notes' } }),
    });
    terminal.enter('/plugins marketplace ./market.json');
    await terminal.answer('Team Notes', KEY.enter);
    await terminal.answer('Trust', KEY.escape);
    await terminal.shows('Install cancelled: Team Notes.');
    expect(await terminal.harness.listPlugins()).toMatchObject([{ version: '1.0.0' }]);

    terminal.enter('/plugins marketplace ./market.json');
    await terminal.answer('Team Notes', KEY.enter);
    await terminal.answer('Trust', KEY.down, KEY.enter);
    await terminal.shows('Updated Team Notes 1.0.0 → 2.0.0 from local-path (notes).');

    const { url } = services().pluginArchive('notes-3.0.0.zip', zipArchive({ 'kimi.plugin.json': JSON.stringify({ name: 'notes', version: '3.0.0' }) }));
    terminal.enter(`/plugins install ${url}`);
    await terminal.answer('notes-3.0.0.zip', KEY.down, KEY.enter);
    await terminal.shows('Install finished', `Migrated notes: local-path → via ${new URL(url).host} 2.0.0 → 3.0.0 (notes).`);
  });

  it('names the old and the new source of a plugin in Chinese', async () => {
    const terminal = await terminalWithNotes();
    setLocale('zh');
    const { url } = services().pluginArchive(
      'notes-3.0.0.zip',
      zipArchive({ 'kimi.plugin.json': JSON.stringify({ name: 'notes', version: '3.0.0' }) }),
    );
    terminal.enter(`/plugins install ${url}`);
    await terminal.answer('notes-3.0.0.zip', KEY.down, KEY.enter);
    await terminal.shows('安装完成');
    expect(terminal.screen()).toContain(
      `已迁移 notes 1.0.0 → 3.0.0（notes），来源：本地路径 → ${new URL(url).host}。`,
    );
  });

  it('runs a plugin command with what the user typed after it', async () => {
    const { terminal, model } = await openConversation([say('Revenue is up.')]);
    await writeFiles(terminal.home.workspace, {
      'finance/kimi.plugin.json': JSON.stringify({ name: 'finance', commands: './commands/' }),
      'finance/commands/report.md': '---\ndescription: Sum up a stock\n---\n\nSum up the numbers of $ARGUMENTS.\n',
    });
    terminal.enter('/plugins install ./finance');
    await terminal.answer('finance', KEY.down, KEY.enter);
    await terminal.shows('Installed finance from local-path (finance).');
    terminal.enter('/reload');
    await terminal.shows('config.toml reloaded');

    await terminal.ask('/finance:report ACME', 'Revenue is up.');

    expect(terminal.screen()).toMatch(/Invoked command: \/finance:report\n\s+ACME/);
    expect(model.requests('main').at(-1)?.texts('user').join('\n')).toContain('Sum up the numbers of ACME.');
    model.verify();
  });
});
