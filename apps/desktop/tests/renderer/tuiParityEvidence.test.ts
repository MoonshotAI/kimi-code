import { describe, expect, it } from 'vitest';

import { buildLedger } from './tuiParityLedger';

function evidenceRecords() {
  return buildLedger().flatMap((entry) =>
    entry.verificationEvidence === undefined ? [] : [entry.verificationEvidence],
  );
}

function invalidEvidence(records: ReturnType<typeof evidenceRecords>): typeof records {
  return records.filter((record) => record.command.trim() === '' || record.exitCode !== 0);
}

describe('TUI parity evidence runner', () => {
  it('defines an executable command and exit code for every evidence record', () => {
    const records = evidenceRecords();
    expect(records.length).toBeGreaterThan(0);
    expect(invalidEvidence(records)).toEqual([]);
  });

  it('collapses repeated evidence into the executable command matrix', () => {
    const commands = [...new Set(evidenceRecords().map((record) => record.command))];
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.every((command) => command.startsWith('cd '))).toBe(true);
  });
});
