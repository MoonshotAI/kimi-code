import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { type Command, Help } from 'commander';
import { describe, expect, it } from 'vitest';

import { createProgram } from '#/cli/commands';

const FEATURE_DIR = resolve(import.meta.dirname, '../../../../tests/e2e/feature-map/features');

interface FeatureDocument {
  features: { sources?: string[] }[];
}

function cliEntries(command: Command, path: readonly string[], help: Help): string[] {
  const options = help
    .visibleOptions(command)
    .filter((option) => option.long !== '--help')
    .map((option) => `cli:${[...path, option.long ?? option.short].join(' ')}`);
  const commands = help
    .visibleCommands(command)
    .filter((sub) => sub.name() !== 'help')
    .flatMap((sub) => [`cli:${[...path, sub.name()].join(' ')}`, ...cliEntries(sub, [...path, sub.name()], help)]);
  return [...options, ...commands];
}

function mappedCliSources(): string[] {
  return readdirSync(FEATURE_DIR)
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => (JSON.parse(readFileSync(join(FEATURE_DIR, file), 'utf8')) as FeatureDocument).features)
    .flatMap((feature) => feature.sources ?? [])
    .filter((source) => source.startsWith('cli:'));
}

describe('E2E feature map', () => {
  it('has a feature for every CLI command and option the help shows, and none that is gone', () => {
    const entries = cliEntries(
      createProgram(
        '0.0.0-test',
        () => {},
        () => {},
      ),
      [],
      new Help(),
    );
    const mapped = new Set(mappedCliSources());

    expect(
      entries.filter((entry) => !mapped.has(entry)),
      'add a feature with these in "sources" to tests/e2e/feature-map/features, and leave "tests" empty if nothing tests it yet',
    ).toEqual([]);
    expect(
      [...mapped].filter((source) => !entries.includes(source)),
      'these sources in tests/e2e/feature-map/features are no longer CLI commands or options; remove them or correct their names',
    ).toEqual([]);
  });
});
