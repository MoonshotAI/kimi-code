import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { Component, Focusable } from '@moonshot-ai/pi-tui';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import {
  otherOpenSessionPids,
  promptSessionOpenElsewhere,
} from '#/tui/controllers/session-occupancy';

const DEAD_PID = 999_999_999;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-session-occupancy-'));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function writePresence(sessionDir: string, name: string, content: string): void {
  const presenceDir = join(sessionDir, 'presence');
  mkdirSync(presenceDir, { recursive: true });
  writeFileSync(join(presenceDir, name), content);
}

function makePromptHost() {
  let panel: (Component & Focusable) | undefined;
  const host = {
    mountEditorReplacement: vi.fn((next: Component & Focusable) => {
      panel = next;
    }),
    restoreEditor: vi.fn(() => {
      panel = undefined;
    }),
  };
  return {
    host,
    panel: (): (Component & Focusable) | undefined => panel,
    picker: (): ChoicePickerComponent => {
      expect(panel).toBeInstanceOf(ChoicePickerComponent);
      return panel as ChoicePickerComponent;
    },
  };
}

describe('otherOpenSessionPids', () => {
  it('deduplicates live markers for other processes and excludes our own pid', async () => {
    const sessionDir = tempDir();
    const body = JSON.stringify({ version: 1, pid: process.pid, startedAt: Date.now() });
    writePresence(sessionDir, 'a.json', body);
    writePresence(sessionDir, 'b.json', body);

    await expect(otherOpenSessionPids(sessionDir, 123_456_789)).resolves.toEqual([process.pid]);
    await expect(otherOpenSessionPids(sessionDir, process.pid)).resolves.toEqual([]);
  });

  it('ignores dead pids, malformed files, non-json files, and a missing presence directory', async () => {
    const sessionDir = tempDir();
    writePresence(sessionDir, 'dead.json', JSON.stringify({ version: 1, pid: DEAD_PID, startedAt: Date.now() }));
    writePresence(sessionDir, 'broken.json', '{not json');
    writePresence(sessionDir, 'null.json', 'null');
    writePresence(sessionDir, 'notes.txt', JSON.stringify({ pid: DEAD_PID }));

    await expect(otherOpenSessionPids(sessionDir)).resolves.toEqual([]);
    await expect(otherOpenSessionPids(join(sessionDir, 'does-not-exist'))).resolves.toEqual([]);
  });
});

describe('promptSessionOpenElsewhere', () => {
  it('renders the warning with session id and holder pids', () => {
    const fake = makePromptHost();
    void promptSessionOpenElsewhere(fake.host, { sessionId: 'ses-example', pids: [4242] });

    const lines = fake.picker().render(90).map((line) => stripVTControlCharacters(line).trimEnd());
    const text = lines.join('\n');
    expect(text).toContain('Session already open');
    expect(text).toContain('ses-example');
    expect(text).toContain('4242');
    expect(text).toContain('Choose another session');
    expect(text).toContain('Resume here anyway');
  });

  it.each([
    {
      expected: 'pick-another',
      answer: (picker: ChoicePickerComponent) => picker.handleInput('\r'),
    },
    {
      expected: 'pick-another',
      answer: (picker: ChoicePickerComponent) => picker.handleInput('\u001B'),
    },
    {
      expected: 'resume-anyway',
      answer: (picker: ChoicePickerComponent) => {
        picker.handleInput('\u001B[B');
        picker.handleInput('\r');
      },
    },
  ])('resolves $expected and restores the editor once', async ({ expected, answer }) => {
    const fake = makePromptHost();
    const pending = promptSessionOpenElsewhere(fake.host, { sessionId: 'ses-open', pids: [4242] });
    answer(fake.picker());

    await expect(pending).resolves.toBe(expected);
    expect(fake.host.restoreEditor).toHaveBeenCalledTimes(1);
    expect(fake.panel()).toBeUndefined();
  });
});
