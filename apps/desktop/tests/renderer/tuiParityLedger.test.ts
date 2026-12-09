import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  APPROVED_EXCLUSIONS,
  APPROVED_KEYBINDING_EXCLUSIONS,
  buildLedger,
  listTuiFiles,
} from './tuiParityLedger';

const REPO_ROOT = resolve(process.cwd(), '../..');
const tuiSource = readFileSync('../../apps/kimi-code/src/tui/commands/registry.ts', 'utf8');
const keybindingSource = readFileSync('../../packages/pi-tui/src/keybindings.ts', 'utf8');

function commandNames(): string[] {
  return [...tuiSource.matchAll(/name: '([^']+)'/g)].map((match) => match[1] ?? '');
}

function keybindingIds(): string[] {
  return [...keybindingSource.matchAll(/"?(tui\.[^"]+)"?: \{/g)].map((match) => match[1] ?? '');
}

function ledgerViolations(entries: ReturnType<typeof buildLedger>): string[] {
  const violations: string[] = [];
  const approvedKeys = new Set<string>(APPROVED_KEYBINDING_EXCLUSIONS);
  const approvedCommands = new Set<string>(APPROVED_EXCLUSIONS);
  for (const entry of entries) {
    if (entry.status === 'todo') {
      const plan = entry.verificationPlan?.trim() ?? '';
      if (plan === '') violations.push(`${entry.id}: missing plan`);
      if (entry.desktopChange.trim() === '') violations.push(`${entry.id}: missing desktop change`);
    }
    if (entry.status === 'parity' || entry.status === 'equivalent') {
      const evidence = entry.verificationEvidence;
      if (evidence?.testFile === undefined || evidence.testName === undefined) {
        violations.push(`${entry.id}: missing evidence`);
        continue;
      }
      if (evidence.exitCode !== 0) violations.push(`${entry.id}: non-zero exit code`);
      const testPath = resolve(REPO_ROOT, evidence.testFile);
      if (!existsSync(testPath)) {
        violations.push(`${entry.id}: missing ${evidence.testFile}`);
        continue;
      }
      if (!readFileSync(testPath, 'utf8').includes(evidence.testName)) {
        violations.push(`${entry.id}: test name missing from ${evidence.testFile}`);
      }
    }
    if (entry.status === 'excluded') {
      const reason = entry.reason?.trim() ?? '';
      if (reason === '') violations.push(`${entry.id}: missing reason`);
      if (entry.id.startsWith('key:')) {
        if (!approvedKeys.has(entry.id.slice(4))) {
          violations.push(`${entry.id}: not approved`);
        }
      } else if (!approvedCommands.has(entry.id.slice(4))) {
        violations.push(`${entry.id}: not approved`);
      }
    }
  }
  return violations;
}

describe('TUI parity ledger', () => {
  const entries = buildLedger();
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  it('covers every TUI command', () => {
    const missing = commandNames().filter((name) => !byId.has(`cmd:${name}`));
    expect(missing).toEqual([]);
  });

  it('covers every TUI keybinding', () => {
    const missing = keybindingIds().filter((id) => !byId.has(`key:${id}`));
    expect(missing).toEqual([]);
  });

  it('covers every TUI component, controller and theme file', () => {
    const missing = listTuiFiles().filter((file) => !byId.has(`file:${file}`));
    expect(missing).toEqual([]);
  });

  it('requires a plan for todo entries and evidence for parity entries', () => {
    expect(ledgerViolations(entries)).toEqual([]);
  });

  it('has unique entry ids', () => {
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
  });
});
