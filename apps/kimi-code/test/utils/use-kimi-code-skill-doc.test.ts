import { describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const SKILL_PATH = resolve(import.meta.dirname, '../../../../skills/use-kimi-code/SKILL.md');

describe('use-kimi-code skill header-file contract', () => {
  it('documents cleanup when the server fails to start or the script is interrupted', async () => {
    const text = await readFile(SKILL_PATH, 'utf8');

    expect(text).toContain('trap cleanup EXIT INT TERM');
    expect(text).toMatch(/fails to start[\s\S]{0,400}still run the cleanup/);
    expect(text).toContain('rm -f "$KAP_HEADER_FILE"');
    expect(text).toMatch(/KAP_PID=""/);
  });

  it('never passes the token on a command line', async () => {
    const text = await readFile(SKILL_PATH, 'utf8');

    const curlLines = [...text.matchAll(/^\s*curl [^\n]*/gm)].map((match) => match[0]);
    expect(curlLines.length).toBeGreaterThan(0);
    for (const line of curlLines) {
      expect(line.includes('Authorization')).toBe(false);
      expect(line.includes('-H "@$KAP_HEADER_FILE"')).toBe(true);
    }
    expect(text).not.toMatch(/--header\s+["']?Authorization:/);
    expect(text).not.toMatch(/Bearer\s+\$\{?[A-Za-z_]*[Tt][Oo][Kk][Ee][Nn]/);
    expect(text).not.toMatch(/[?&]token=/);
  });
});
