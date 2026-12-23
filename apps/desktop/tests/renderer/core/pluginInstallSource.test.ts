import { describe, expect, it } from 'vitest';

import {
  isAllowedRemotePluginInstallSource,
  isValidPluginCatalogId,
  parsePluginInstallQuery,
  stripPluginInstallQuery,
} from '../../../src/renderer/core/lib/pluginInstallSource';

describe('isAllowedRemotePluginInstallSource', () => {
  it.each([
    'https://plugins.example.com/demo-1.0.0.zip',
    'http://plugins.example.com/demo.zip',
    'https://git.example.com/team/ext/-/tree/main/plugins/demo',
    'git@git.example.com:team/ext.git',
    'git@git.example.com:team/ext#main',
    'git@git.example.com:team/ext.git#main:plugins/demo',
  ])('accepts remote source %s', (source) => {
    expect(isAllowedRemotePluginInstallSource(source)).toBe(true);
  });

  it.each([
    '',
    '/tmp/evil-plugin',
    './evil-plugin',
    '~/evil-plugin',
    'C:\\evil\\plugin',
    '\\\\attacker\\share\\plugin',
    'file:///tmp/evil.zip',
    'javascript:alert(1)',
    'data:text/plain,x',
    'https:///a.zip',
    'https://user:secret@plugins.example.com/a.zip',
    'https://user@plugins.example.com/a.zip',
    'https://plugins.example.com\\a.zip',
    ' https://plugins.example.com/a.zip',
    'https://plugins.example.com/a.zip\n',
    'https://plugins.example.com/a.zip\u0000',
    `https://plugins.example.com/${'a'.repeat(2048)}`,
    'git@git.example.com:team/../etc',
    'git@git.example.com:team/ext#../main',
    'git@git.example.com:team/ext;touch x',
    'ssh://git@git.example.com/team/ext.git',
  ])('rejects %j', (source) => {
    expect(isAllowedRemotePluginInstallSource(source)).toBe(false);
  });

  it('rejects non-string input', () => {
    expect(isAllowedRemotePluginInstallSource(undefined)).toBe(false);
    expect(isAllowedRemotePluginInstallSource(42)).toBe(false);
  });
});

describe('isValidPluginCatalogId', () => {
  it('accepts catalog ids and rejects traversal or invalid starts', () => {
    expect(isValidPluginCatalogId('official-plugin')).toBe(true);
    expect(isValidPluginCatalogId('a.b_c-1')).toBe(true);
    expect(isValidPluginCatalogId('-bad')).toBe(false);
    expect(isValidPluginCatalogId('../evil')).toBe(false);
    expect(isValidPluginCatalogId('a'.repeat(129))).toBe(false);
    expect(isValidPluginCatalogId(null)).toBe(false);
  });
});

describe('plugin install launch query', () => {
  it('reads a single allowed installPlugin source', () => {
    expect(
      parsePluginInstallQuery('?installPlugin=https%3A%2F%2Fplugins.example.com%2Fdemo-1.0.0.zip&x=1'),
    ).toBe('https://plugins.example.com/demo-1.0.0.zip');
  });

  it('ignores missing, duplicated or unsafe installPlugin values', () => {
    expect(parsePluginInstallQuery('')).toBeNull();
    expect(parsePluginInstallQuery('?installPlugin=%2Ftmp%2Fevil-plugin')).toBeNull();
    expect(
      parsePluginInstallQuery('?installPlugin=https%3A%2F%2Fa.example.com%2Fa.zip&installPlugin=https%3A%2F%2Fb.example.com%2Fb.zip'),
    ).toBeNull();
  });

  it('strips installPlugin while keeping other params and the hash', () => {
    expect(
      stripPluginInstallQuery('http://127.0.0.1:5173/app?token=1&installPlugin=https%3A%2F%2Fa.example.com%2Fa.zip#/s'),
    ).toBe('/app?token=1#/s');
    expect(stripPluginInstallQuery('http://127.0.0.1:5173/?installPlugin=x')).toBe('/');
    expect(stripPluginInstallQuery('http://127.0.0.1:5173/?token=1')).toBeNull();
  });
});
