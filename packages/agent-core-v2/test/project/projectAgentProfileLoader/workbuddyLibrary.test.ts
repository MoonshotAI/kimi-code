import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'bun:test';

import { parseAgentFileText } from '#/project/projectAgentProfileLoader/internal/agentFile';

const libraryRoot = resolve(import.meta.dir, '..', '..', '..', '..', '..', 'workbuddy-agents-all');
const agentsDir = join(libraryRoot, 'agents');
const present = existsSync(agentsDir);

describe.skipIf(!present)('WorkBuddy expert library', () => {
  it('parses every shipped agent file and keeps names aligned with filenames', async () => {
    const files = (await readdir(agentsDir)).filter((file) => file.endsWith('.md')).toSorted();
    expect(files.length).toBeGreaterThan(0);

    const names = new Set<string>();
    const failures: string[] = [];
    for (const file of files) {
      const text = await readFile(join(agentsDir, file), 'utf8');
      try {
        const definition = parseAgentFileText({ path: file, source: 'extra', text });
        names.add(definition.name);
        if (definition.name !== file.replace(/\.md$/, '')) {
          failures.push(`${file}: name is ${definition.name}`);
        }
      } catch (error) {
        failures.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    expect(failures).toEqual([]);
    expect(names.size).toBe(files.length);
  });

  it('keeps catalog.json and the skill catalog pointing at files that exist', async () => {
    const catalog = JSON.parse(
      await readFile(join(libraryRoot, 'catalog.json'), 'utf8'),
    ) as { agentNames?: string[] }[];
    const files = new Set(
      (await readdir(agentsDir)).filter((file) => file.endsWith('.md')).map((file) => file.slice(0, -'.md'.length)),
    );

    const missing = catalog
      .flatMap((entry) => entry.agentNames ?? [])
      .filter((name) => !files.has(name));
    expect(missing).toEqual([]);
  });
});
