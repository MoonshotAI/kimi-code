import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { APPROVED_EXCLUSIONS } from './tuiParityLedger';

const tuiSource = readFileSync('../../apps/kimi-code/src/tui/commands/registry.ts', 'utf8');
const vueSource = readFileSync('../../packages/app-core/src/lib/slashCommands.ts', 'utf8');

function captured(match: RegExpMatchArray): string {
  const value = match[1];
  if (value === undefined) throw new Error('missing regex capture group');
  return value;
}

function tuiCommands(): Set<string> {
  return new Set([...tuiSource.matchAll(/name: '([^']+)'/g)].map(captured));
}

function vueCommands(): Set<string> {
  return new Set([...vueSource.matchAll(/name: '\/([^']+)'/g)].map(captured));
}

function missingCommands(tui: Set<string>, vue: Set<string>): string[] {
  return [...tui]
    .filter((name) => !vue.has(name) && NO_VUE_COMMAND[name] === undefined)
    .toSorted();
}

/**
 * TUI commands deliberately absent from the Vue command list. Every entry
 * needs a reason; `both` entries also name where the Vue UI exposes the same
 * capability outside a slash command.
 */
const NO_VUE_COMMAND: Readonly<
  Record<string, { readonly reason: string; readonly equivalent?: string }>
> = {
  editor: {
    reason: 'The TUI external-editor handoff has no Vue equivalent; the composer owns editing there.',
  },
  'reload-tui': {
    reason: 'tui.toml UI preferences do not exist in the Vue renderer.',
  },
  web: {
    reason: 'The TUI hands the session to the Web UI and exits; a web client cannot hand off to itself.',
  },
  desktop: {
    reason: 'The TUI hands the session to the desktop app; the desktop is already the host.',
  },
  exit: {
    reason: 'Closing the TUI process has no meaning inside a browser or desktop window.',
  },
  clipboard: {
    reason:
      'TUI clipboard-paste diagnostics; the Vue /clipboard alias points at /copy, which is a different capability.',
  },
  find: {
    reason: 'The TUI transcript pager is replaced by the Vue in-conversation search.',
    equivalent: 'apps/desktop/src/renderer/components/chat/TranscriptSearch.vue',
  },
  workspace: {
    reason:
      'The TUI workspace picker (git repositories and worktrees) maps to the Vue account-menu business workspace switcher.',
    equivalent: 'account menu business workspace switcher',
  },
  'export-debug-zip': {
    reason: 'The Vue export command already downloads a ZIP archive of the session.',
    equivalent: '/export',
  },
};

const SHARED_EQUIVALENTS: ReadonlyArray<readonly [string, string]> = Object.entries(
  NO_VUE_COMMAND,
).flatMap(([name, entry]) =>
  entry.equivalent === undefined ? [] : [[name, entry.equivalent] as const],
);

describe('ledger exclusions', () => {
  it('matches the approved exclusion list', () => {
    expect(Object.keys(NO_VUE_COMMAND).toSorted()).toEqual([...APPROVED_EXCLUSIONS].toSorted());
  });
});

describe('TUI ↔ Vue slash command parity', () => {
  it('has a Vue command or a documented exemption for every TUI command', () => {
    const missing = missingCommands(tuiCommands(), vueCommands());

    expect(
      missing,
      `TUI commands with no Vue command and no NO_VUE_COMMAND entry: ${missing.join(', ')}. ` +
        'Add the command to packages/app-core/src/lib/slashCommands.ts, or add a reasoned ' +
        'NO_VUE_COMMAND entry (with an equivalent when the Vue UI covers it elsewhere).',
    ).toEqual([]);
  });

  it('keeps every exemption real', () => {
    const tui = tuiCommands();

    for (const [name, entry] of Object.entries(NO_VUE_COMMAND)) {
      expect(tui.has(name), `${name} is exempted but is not a TUI command`).toBe(true);
      expect(entry.reason.trim().length, `${name} needs a non-empty reason`).toBeGreaterThan(0);
    }
  });

  it('documents a Vue equivalent for every "both" exemption', () => {
    for (const [name, equivalent] of SHARED_EQUIVALENTS) {
      expect(equivalent.trim().length, `${name} has an empty equivalent`).toBeGreaterThan(0);
    }
    expect(SHARED_EQUIVALENTS.map(([name]) => name).toSorted()).toEqual([
      'export-debug-zip',
      'find',
      'workspace',
    ]);
  });

  it('lists the commands this change made shared', () => {
    const tui = tuiCommands();
    const vue = vueCommands();

    expect(vue.has('worktree')).toBe(true);
    expect(vue.has('advisor')).toBe(true);
    expect(tui.has('cron')).toBe(true);
    expect(vue.has('cron')).toBe(true);
  });

  it('does not treat a Vue alias as a command of its own', () => {
    const vue = vueCommands();

    expect(vue.has('resume')).toBe(false);
    expect(vue.has('config')).toBe(false);
    expect(vue.has('rename')).toBe(false);
  });
});
