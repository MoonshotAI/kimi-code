import { describe, expect, it } from 'vitest';

import { classifyPluginSourceType } from '../src/composables/pluginSourceType';

describe('classifyPluginSourceType', () => {
  it.each([
    ['https://github.com/acme/plugins', 'github'],
    ['https://github.com/acme/plugins/tree/main/packages/acme-board', 'github'],
    ['https://github.com/acme/plugins.git#main:packages/acme-board', 'github'],
    ['https://git.example.com/acme/plugins/-/tree/main', 'git'],
    ['https://git.example.com/acme/team/plugins/-/tree/main/packages/acme-board', 'git'],
    ['https://git.example.com/acme/single-plugin.git', 'git'],
    ['https://git.example.com/acme/plugins.git#main:packages/acme-board', 'git'],
    ['https://git.example.com/acme/plugins#:packages/acme-board', 'git'],
    ['ssh://git@git.example.com/acme/plugins.git#main:packages/acme-board', 'git'],
    ['git@git.example.com:acme/plugins.git#v1.2.0:plugins/demo', 'git'],
    ['file:///tmp/acme-plugins.git#main:packages/acme-board', 'git'],
    ['/tmp/acme-plugins.git#main:packages/acme-board', 'git'],
    ['https://artifacts.example.com/plugin.zip', 'http_url'],
    ['https://artifacts.example.com/monorepo.zip#subdir=packages/acme-board', 'http_url'],
    ['/tmp/local-plugin', 'local_path'],
  ] as const)('classifies %s as %s', (input, expected) => {
    expect(classifyPluginSourceType(input)).toBe(expected);
  });
});
