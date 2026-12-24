import { stripVTControlCharacters } from 'node:util';

import type { PluginInfo } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it } from 'vitest';

import { pluginsInfoParts, pluginsListParts } from '#/tui/components/messages/plugins-status-panel';
import { styledPanelLine } from '#/tui/components/messages/usage-panel';

const DEMO: PluginInfo = {
  id: 'demo',
  displayName: 'Demo',
  version: '1.0.0',
  enabled: true,
  state: 'ok',
  skillCount: 0,
  mcpServerCount: 0,
  enabledMcpServerCount: 0,
  hookCount: 0,
  commandCount: 0,
  hasErrors: false,
  source: 'local-path',
  origin: 'custom',
  installedAt: '2026-01-01T00:00:00.000Z',
  root: '/plugins/demo',
  skills: [],
  commands: [],
  hooks: [],
  mcpServers: [],
  diagnostics: [],
} as PluginInfo;

const listed = (plugin: Partial<PluginInfo>) =>
  pluginsListParts({ plugins: [{ ...DEMO, ...plugin }] }).map(styledPanelLine).map(stripVTControlCharacters);
const described = (plugin: Partial<PluginInfo>) =>
  pluginsInfoParts({ info: { ...DEMO, ...plugin } }).map(styledPanelLine).map(stripVTControlCharacters);
const zip = (originalSource: string) => ({ source: 'zip-url', originalSource }) as const;
const github = {
  source: 'github',
  github: { owner: 'acme', repo: 'demo', ref: { kind: 'tag', value: 'v1' }, installedSha: 'abc1234' },
} as const;

describe('what /plugins tells about a plugin', () => {
  it.each([
    { name: 'made by Kimi', plugin: zip('https://code.kimi.com/kimi-code/plugins/official/demo.zip'), tags: '[via code.kimi.com] [official]', trust: 'Trust:  official (Kimi-built and -maintained)' },
    { name: 'made by Kimi for computer use', plugin: zip('https://cdn.kimi.com/kimi-computer-use/demo.zip'), tags: '[via cdn.kimi.com] [official]', trust: 'Trust:  official (Kimi-built and -maintained)' },
    { name: 'reviewed by Kimi', plugin: zip('https://code.kimi.ai/kimi-code/plugins/curated/demo.zip'), tags: '[via code.kimi.ai] [curated]', trust: 'Trust:  curated (Kimi-reviewed, upstream-maintained)' },
    { name: 'served from a look-alike host', plugin: zip('https://code.kimi.com.example/kimi-code/plugins/official/demo.zip'), tags: '[via code.kimi.com.example] [third-party]', trust: 'Trust:  third-party' },
    { name: 'served without encryption', plugin: zip('http://code.kimi.com/kimi-code/plugins/official/demo.zip'), tags: '[via code.kimi.com] [third-party]', trust: 'Trust:  third-party' },
    { name: 'from GitHub', plugin: github, tags: '[github acme/demo@v1] [third-party]', trust: 'Trust:  third-party' },
  ])('says who stands behind a plugin $name', ({ plugin, tags, trust }) => {
    expect(listed(plugin)).toEqual([`Demo (demo) 1.0.0 ${tags} | enabled`, '  skills: 0']);
    expect(described(plugin)).toContain(trust);
  });

  it('marks a plugin of the organization as managed, whatever its switch says', () => {
    const plugin: Partial<PluginInfo> = {
      managed: true,
      enabled: false,
      mcpServerCount: 1,
      enabledMcpServerCount: 1,
      mcpServers: [{ name: 'search', runtimeName: 'plugin-demo:search', enabled: true, transport: 'stdio', command: 'node', cwd: '/srv' }],
    };

    expect(listed(plugin)[0]).toBe('Demo (demo) 1.0.0 [organization-managed] [managed] | managed');
    expect(described(plugin)).toContain('Trust:  managed (organization-managed, read-only)');
    expect(described(plugin)).toContain('  Managed by your organization; MCP servers cannot be toggled.');
    expect(described(plugin)).toContain('    command: node');
    expect(described(plugin)).toContain('    cwd: /srv');
    expect(described(plugin).join('\n')).not.toContain('/plugins mcp disable');
  });

  it('points a user with a broken plugin to its problems', () => {
    const broken: Partial<PluginInfo> = {
      version: undefined,
      enabled: false,
      state: 'error',
      hasErrors: true,
      diagnostics: [
        { severity: 'error', message: 'the manifest has no name' },
        { severity: 'warn', message: 'a command is missing' },
      ],
    };

    expect(listed(broken)).toEqual([
      'Demo (demo) - [local-path] [third-party] | disabled [error]',
      '  skills: 0 | diagnostics: see /plugins info',
    ]);
    expect(described(broken)).toContain('Status: disabled | state: error');
    expect(described(broken).slice(-3)).toEqual([
      'Diagnostics:',
      '  [error] the manifest has no name',
      '  [warn] a command is missing',
    ]);
  });

  it('shows which commit of a repository is installed and when it was last updated', () => {
    const lines = described({ ...github, updatedAt: '2026-02-01T00:00:00.000Z' });

    expect(lines).toContain('GitHub: acme/demo @tag:v1');
    expect(lines).toContain('Installed SHA: abc1234');
    expect(lines).toContain('Installed at: 2026-01-01T00:00:00.000Z');
    expect(lines).toContain('Last updated: 2026-02-01T00:00:00.000Z');
    expect(described({ updatedAt: DEMO.installedAt }).join('\n')).not.toContain('Last updated:');
  });
});
