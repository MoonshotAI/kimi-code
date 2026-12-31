import { describe, expect, it } from 'vitest';

import {
  computeEditStats,
  computeWriteStats,
  pickChip,
} from '#/tui/components/messages/tool-renderers/chip';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

function strip(text: string): string {
  return text.replaceAll(/\[[0-9;]*m/g, '');
}

function call(name: string, args: Record<string, unknown> = {}): ToolCallBlockData {
  return { id: 'tc', name, args };
}

function result(output: string, isError = false): ToolResultBlockData {
  return { tool_call_id: 'tc', output, is_error: isError };
}

function chipFor(name: string, args: Record<string, unknown>, out: ToolResultBlockData): string {
  const provider = pickChip(name);
  return strip(provider?.(call(name, args), out) ?? '');
}

describe('chip registry', () => {
  it('Bash has no chip (exit code is not surfaced)', () => {
    expect(pickChip('AskUserQuestion')).toBeUndefined();
  });

  it('Edit chip shows +N -M from args diff', () => {
    const c = chipFor(
      'Edit',
      { path: 'foo.ts', old_string: 'a\nb\nc', new_string: 'a\nB\nc\nd' },
      result('Replaced 1 occurrence in foo.ts'),
    );
    expect(c).toMatch(/\+\d+/);
    expect(c).toMatch(/-\d+/);
  });

  it('Write chip shows N lines from content arg', () => {
    expect(chipFor('Write', { path: 'a.txt', content: 'a\nb\nc\n' }, result('Wrote a.txt'))).toBe(
      '3 lines',
    );
  });

  it('Read chip shows line count', () => {
    expect(chipFor('Read', { path: 'a.ts' }, result('1\tfoo\n2\tbar\n3\tbaz'))).toBe('3 lines');
  });

  it('Read chip handles single line as singular', () => {
    expect(chipFor('Read', { path: 'a.ts' }, result('1\tfoo'))).toBe('1 line');
  });

  it('Read chip describes media results instead of line counts', () => {
    const mediaOutput = JSON.stringify([
      { type: 'text', text: '<image path="/tmp/shot.png">' },
      { type: 'image_url', imageUrl: { url: 'kimi-file://f_1' } },
      { type: 'text', text: '</image>' },
    ]);
    expect(chipFor('Read', { path: '/tmp/shot.png' }, result(mediaOutput))).toBe('image · uploaded');
  });

  it('Grep chip counts files in the default files_with_matches mode', () => {
    expect(chipFor('Grep', { pattern: 'foo' }, result('a.ts\nb.ts\nc.ts'))).toBe('3 files');
    expect(chipFor('Grep', { pattern: 'foo' }, result('a.ts'))).toBe('1 file');
  });

  it('Grep chip counts matches and their files in content mode', () => {
    const content = { pattern: 'foo', output_mode: 'content' };
    expect(chipFor('Grep', content, result('src/a.ts:1:foo\nsrc/a.ts:9:foo\nsrc/b.ts:2:foo'))).toBe(
      '3 matches across 2 files',
    );
    expect(chipFor('Grep', content, result('src/a.ts:1:foo\nsrc/a.ts:9:foo'))).toBe(
      '2 matches in 1 file',
    );
    expect(
      chipFor('Grep', content, result('src/a.ts-1-import x\nsrc/a.ts:2:foo\n--\nsrc/b.ts:5:foo')),
    ).toBe('2 matches across 2 files');
  });

  it('Grep chip sums the per-file counts in count_matches mode', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'count_matches' },
        result('Found 5 total occurrences across 2 files.\nsrc/a.ts:3\nsrc/b.ts:2'),
      ),
    ).toBe('5 matches across 2 files');
  });

  it('Grep chip sums the rows of a count_matches result unless a summary line gives the totals', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'count_matches' },
        result('src/a.ts:3\nsrc/b.ts:2'),
      ),
    ).toBe('5 matches across 2 files');
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'count_matches' },
        result('Found 90 total occurrences across 12 files.\nsrc/a.ts:3\nsrc/b.ts:2'),
      ),
    ).toBe('90 matches across 12 files');
  });

  it('Grep chip counts files only when unnumbered content rows can be context', () => {
    const unnumberedContext = { pattern: 'foo', output_mode: 'content', '-n': false, '-C': 1 };
    expect(
      chipFor('Grep', unnumberedContext, result('src/a.ts:import x\nsrc/a.ts:foo\nsrc/b.ts:foo')),
    ).toBe('2 files');
    const unnumbered = { pattern: 'foo', output_mode: 'content', '-n': false };
    expect(chipFor('Grep', unnumbered, result('src/a.ts:foo\nsrc/a.ts:bar\nsrc/b.ts:foo'))).toBe(
      '3 matches across 2 files',
    );
  });

  it('Grep chip leaves the notices out of the count', () => {
    expect(chipFor('Grep', { pattern: 'foo' }, result(''))).toBe('no matches');
    expect(chipFor('Grep', { pattern: 'foo' }, result('No matches found'))).toBe('no matches');
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo' },
        result('a.ts\nb.ts\nResults truncated to 2 lines (total: 9). Use offset=2 to see more.'),
      ),
    ).toBe('9 files');
  });

  it('Glob chip leaves the empty-result sentence out of the count', () => {
    expect(chipFor('Glob', { pattern: '*.ts' }, result('No matches found'))).toBe('no files');
  });

  it('Glob chip leaves the backend diagnostics out of the count', () => {
    expect(
      chipFor(
        'Glob',
        { pattern: '**/*.ts' },
        result(
          [
            'Glob timed out after 60s; partial results returned.',
            '[stdout truncated at 65536 bytes; results may be incomplete — use a more specific pattern]',
            'Glob completed with warnings; some directories could not be read: EACCES /root',
            '[Truncated at 200 matches — use a more specific pattern]',
            'Only the first 200 matches are returned.',
            'a.ts',
            'b.ts',
            'Found 200 matches',
          ].join('\n'),
        ),
      ),
    ).toBe('2+ files');
  });

  it('Glob chip shows file count', () => {
    expect(chipFor('Glob', { pattern: '**/*.ts' }, result('a.ts\nb.ts'))).toBe('2 files');
  });

  it.each([
    'To retrieve all collected matches in one search, omit offset and use head_limit=0.',
    'To remove the match-count limit, omit offset and use head_limit=0.',
  ])('counts only paths on a Glob page with continuation notice: %s', (notice) => {
    const output = [
      'Showing matches 1–100 of 347.',
      'Continue with the same search arguments and offset=100.',
      notice,
      ...Array.from({ length: 100 }, (_, i) => `file-${String(i)}.ts`),
    ].join('\n');
    expect(chipFor('Glob', {}, result(output))).toBe('100+ files');
  });

  it.each([
    'No more matches at offset=347 in the current result set (347 matches).',
    'No matches collected; search incomplete.',
  ])('does not count an empty Glob page as a file: %s', (output) => {
    expect(chipFor('Glob', {}, result(output))).toBe('');
  });

  it('distinguishes the last Glob page from incomplete search results', () => {
    expect(chipFor('Glob', {}, result('Showing matches 3–4 of 4.\nc.ts\nd.ts'))).toBe('2 files');
    expect(chipFor('Glob', {}, result('Showing matches 3–4 of 4 collected matches (partial result set).\nc.ts\nd.ts'))).toBe('2+ files');
  });

  it('keeps notice-like file names and leaves Grep interpretation unchanged', () => {
    expect(chipFor('Glob', {}, result('Showing matches.ts\nContinue with.txt\nNo more matches.ts'))).toBe('3 files');
    expect(chipFor('Grep', {}, result('Showing matches 1–2 of 3.'))).toBe('1 file');
  });

  it('FetchURL chip shows size and is non-empty', () => {
    const out = chipFor('FetchURL', { url: 'https://example.com' }, result('hello world'));
    expect(out).toMatch(/\d+\s*B/);
  });

  it('WebSearch chip shows result count', () => {
    expect(chipFor('WebSearch', { query: 'kimi' }, result('1. Alpha\n2. Beta\n3. Gamma'))).toBe(
      '3 results',
    );
  });

  it('Think tool has no chip', () => {
    expect(pickChip('Think')).toBeUndefined();
  });

  it('GetGoal chip shows the current status', () => {
    expect(chipFor('GetGoal', {}, result('{"goal":{"status":"active"}}'))).toBe('active');
  });

  it('GetGoal chip shows when there is no current goal', () => {
    expect(chipFor('GetGoal', {}, result('{"goal":null}'))).toBe('no goal');
  });

  it('CreateGoal chip shows the created status', () => {
    expect(chipFor('CreateGoal', { objective: 'Ship feature X' }, result('{"goal":{"status":"active"}}'))).toBe('active');
  });

  it('SetGoalBudget has no chip because the budget is in the header argument', () => {
    expect(pickChip('SetGoalBudget')).toBeUndefined();
  });

  it('UpdateGoal has no chip because the status is in the header label', () => {
    expect(pickChip('UpdateGoal')).toBeUndefined();
  });

  it('Unknown tools have no chip', () => {
    expect(pickChip('SomethingElse')).toBeUndefined();
  });
});

describe('computeWriteStats', () => {
  it('returns zero lines for empty content', () => {
    expect(computeWriteStats({})).toEqual({ lines: 0 });
    expect(computeWriteStats({ content: '' })).toEqual({ lines: 0 });
  });

  it('counts a single line with no trailing newline', () => {
    expect(computeWriteStats({ content: 'hello' })).toEqual({ lines: 1 });
  });

  it('ignores trailing newline so "a\\nb\\n" is 2 lines', () => {
    expect(computeWriteStats({ content: 'a\nb\n' })).toEqual({ lines: 2 });
    expect(computeWriteStats({ content: 'a\nb' })).toEqual({ lines: 2 });
  });
});

describe('computeEditStats', () => {
  it('returns zero when both strings are empty', () => {
    expect(computeEditStats({})).toEqual({ added: 0, removed: 0 });
    expect(computeEditStats({ old_string: '', new_string: '' })).toEqual({
      added: 0,
      removed: 0,
    });
  });

  it('counts added and removed lines for a replacement', () => {
    const stats = computeEditStats({ old_string: 'a\nb\nc', new_string: 'a\nB\nc\nd' });
    expect(stats.added).toBeGreaterThan(0);
    expect(stats.removed).toBeGreaterThan(0);
  });

  it('counts only adds when old is empty', () => {
    const stats = computeEditStats({ old_string: '', new_string: 'x\ny\nz' });
    expect(stats.added).toBe(3);
    expect(stats.removed).toBe(0);
  });
});

describe('Bash chip', () => {
  it('counts the hidden output lines once they outgrow the collapsed card', () => {
    const chip = pickChip('Bash')!;
    const call = { id: 'tc', name: 'Bash', args: { command: 'ls' } };
    expect(chip(call, { tool_call_id: 'tc', output: 'a\n\nb\nc\nd\n', is_error: false })).toBe('3 more lines');
    expect(chip(call, { tool_call_id: 'tc', output: 'a\nb\nc\nd\ne', is_error: false })).toBe('4 more lines');
    expect(chip(call, { tool_call_id: 'tc', output: 'a\n\nb\nc\n', is_error: false })).toBe('');
    expect(chip(call, { tool_call_id: 'tc', output: 'only', is_error: false })).toBe('');
    expect(chip(call, { tool_call_id: 'tc', output: '', is_error: false })).toBe('');
  });
});

describe('Bash chip on a failed command', () => {
  it('stays silent so the error preview trailer owns the hidden-line count', () => {
    const chip = pickChip('Bash')!;
    const call = { id: 'tc', name: 'Bash', args: { command: 'ls' } };
    expect(chip(call, { tool_call_id: 'tc', output: 'a\nb\nc\nd\ne', is_error: true })).toBe('');
  });
});

describe('Grep chip without line numbers', () => {
  it('counts every row as a match but each file once', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'content', '-n': false },
        result('a.ts:foo\na.ts:foo again\nb.ts:foo'),
      ),
    ).toBe('3 matches across 2 files');
  });
});

describe('Grep chip on paginated and unusual output', () => {
  it('uses the count-mode summary total instead of the current page', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'count_matches', head_limit: 2 },
        result(
          'Found 40 total occurrences across 12 files.\nResults truncated to 2 lines (total: 12). Use offset=2 to see more.\na.ts:3\nb.ts:2',
        ),
      ),
    ).toBe('40 matches across 12 files');
  });

  it('keeps a Windows drive letter inside the path of an unnumbered content row', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'content', '-n': false },
        result('C:/outside/a.ts:foo\nC:/outside/b.ts:foo'),
      ),
    ).toBe('2 matches across 2 files');
  });

  it('leaves the continuation lines of a Glob traversal warning out of the file count', () => {
    expect(
      chipFor(
        'Glob',
        { pattern: '**/*.ts' },
        result(
          'Glob completed with warnings; some directories could not be read: rg: /x: Permission denied (os error 13)\nrg: /y: Permission denied (os error 13)\na.ts\nb.ts',
        ),
      ),
    ).toBe('2+ files');
  });
});

describe('Grep chip on an empty count-mode page', () => {
  it('keeps the summary totals when the offset is past the last row', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'count_matches', offset: 12 },
        result('Found 40 total occurrences across 12 files.'),
      ),
    ).toBe('40 matches across 12 files');
  });
});

describe('Bash chip and whitespace-only rows', () => {
  it('counts rows the way the outcome rows do, so blank separators never claim hidden lines', () => {
    const chip = pickChip('Bash')!;
    const call = { id: 'tc', name: 'Bash', args: { command: 'ls' } };
    expect(chip(call, { tool_call_id: 'tc', output: 'a\n   \nb\nc', is_error: false })).toBe('');
    expect(chip(call, { tool_call_id: 'tc', output: 'a\n   \nb\nc\nd', is_error: false })).toBe(
      '3 more lines',
    );
  });
});

describe('Grep chip on paginated content results', () => {
  const page = 'src/a.ts:1:foo\nsrc/a.ts:9:foo\nsrc/b.ts:2:foo';
  const notice = 'Results truncated to 3 lines (total: 1000). Use offset=3 to see more.';

  it('reports the tool total and leaves the files out, since only the page is known', () => {
    expect(
      chipFor('Grep', { pattern: 'foo', output_mode: 'content', head_limit: 3 }, result(`${page}\n${notice}`)),
    ).toBe('1000 matches');
  });

  it('still counts only the page files when context rows make matches uncountable', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'content', '-n': false, '-C': 1, head_limit: 3 },
        result(`src/a.ts:foo\nsrc/a.ts:bar\nsrc/b.ts:foo\n${notice}`),
      ),
    ).toBe('2 files');
  });
});

describe('Grep and Glob chips on an incomplete result set', () => {
  it('marks the counts as lower bounds when Grep timed out or hit its output cap', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo' },
        result(
          'a.ts\nb.ts\nGrep timed out after 30s; partial results returned. Narrow the path, glob, or pattern and retry for complete results.',
        ),
      ),
    ).toBe('2+ files');
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'count_matches' },
        result(
          'Found 40 total occurrences across 12 files.\na.ts:30\nb.ts:10\n[Output truncated at 1048576 bytes of rg output — the result set is incomplete. Narrow the pattern, path, or glob filters and re-run to recover complete results.]',
        ),
      ),
    ).toBe('40+ matches across 12+ files');
  });

  it('marks a capped Glob result the same way', () => {
    expect(
      chipFor(
        'Glob',
        { pattern: '**/*.ts' },
        result(
          '[Truncated at 1000 matches — use a more specific pattern]\nOnly the first 1000 matches are returned.\na.ts\nb.ts',
        ),
      ),
    ).toBe('2+ files');
  });
});

describe('Grep chip on paginated numbered content with context rows', () => {
  it('counts the page rows instead of the pagination total, which includes context rows', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'content', '-C': 1, head_limit: 4 },
        result(
          'src/a.ts-1-import x\nsrc/a.ts:2:foo\nsrc/a.ts-3-export y\n--\nResults truncated to 4 lines (total: 12). Use offset=4 to see more.',
        ),
      ),
    ).toBe('1 match in 1 file');
  });
});

describe('Grep chip with a zero-valued context flag', () => {
  it('keeps the exact match count, since -C 0 asks for no context rows', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'content', '-n': false, '-C': 0 },
        result('src/a.ts:foo\nsrc/a.ts:foo again\nsrc/b.ts:foo'),
      ),
    ).toBe('3 matches across 2 files');
  });
});

describe('Grep chip when -C overrides -A/-B', () => {
  it('follows the effective flag, since a defined -C makes the backend drop -A and -B', () => {
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo', output_mode: 'content', '-n': false, '-C': 0, '-A': 2 },
        result('src/a.ts:foo\nsrc/a.ts:foo again\nsrc/b.ts:foo'),
      ),
    ).toBe('3 matches across 2 files');
  });
});

describe('chips for a search the tool cut short before any row', () => {
  it('stay silent so the notice row is not contradicted by an exact-looking count', () => {
    expect(
      chipFor(
        'Glob',
        { pattern: '**/*.ts' },
        result('Glob timed out after 60s; partial results returned.'),
      ),
    ).toBe('');
    expect(
      chipFor(
        'Grep',
        { pattern: 'foo' },
        result(
          '[Output truncated at 1048576 bytes of rg output — the result set is incomplete. Narrow the pattern, path, or glob filters and re-run to recover complete results.]',
        ),
      ),
    ).toBe('');
  });
});

describe('Glob chip with unreadable directories', () => {
  it('reads as a lower bound, since part of the tree was skipped', () => {
    expect(
      chipFor(
        'Glob',
        { pattern: '**/*.ts' },
        result('Glob completed with warnings; some directories could not be read: rg: /x: Permission denied\na.ts\nb.ts'),
      ),
    ).toBe('2+ files');
  });
});

describe('chips and the per-line spill pointer', () => {
  const pointer =
    '[Per-line truncation occurred; the complete output was saved to a file.\noutput_path: /tmp/kimi/tool-output.txt\nnext_step: Use Read with output_path to page through the saved output, or Grep to search it.]';

  it('leave the appended pointer out of line and file counts', () => {
    const chip = pickChip('Bash')!;
    const call = { id: 'tc', name: 'Bash', args: { command: 'cat x' } };
    expect(chip(call, { tool_call_id: 'tc', output: `a\nb\nc\nd\n${pointer}`, is_error: false })).toBe('3 more lines');
    expect(chipFor('Grep', { pattern: 'foo' }, result(`a.ts\nb.ts\n${pointer}`))).toBe('2 files');
  });
});

describe('chips of a search that left files out', () => {
  const ignored = '2 matching files are excluded by ignore files such as .gitignore; set include_ignored to include them.';
  const denied = (tools: string) => `Files covered by a ${tools} deny rule are never included in the results.`;
  const skipped = 'rg: ./locked: Permission denied (os error 13)\n(+2 more)';

  it.each([
    ['Grep', `a.ts\nb.ts\n${ignored}`, '2 files'],
    ['Glob', `a.ts\nb.ts\n${ignored}`, '2 files'],
    ['Glob', `No matches found\n${ignored}`, 'no files'],
    ['Grep', `a.ts\nb.ts\n${denied('Read')}`, '2 files'],
    ['Glob', `${denied('Read or Glob')}\na.ts\nb.ts\nFound 2 matches`, '2 files'],
    ['Glob', `${denied('Read or Glob')}\nNo matches found`, 'no files'],
  ])('counts only the files that %s lists', (name, output, expected) => {
    expect(chipFor(name, { pattern: '*.ts' }, result(output))).toBe(expected);
  });

  it.each([
    ['Grep', `a.ts\nb.ts\nSome paths could not be read and were not searched:\n${skipped}`],
    ['Glob', `Glob completed with warnings; some directories could not be read: ${skipped}\nShowing matches 1–2 of 2 collected matches (partial result set).\na.ts\nb.ts`],
  ])('marks the count as partial when %s could not read some paths', (name, output) => {
    expect(chipFor(name, { pattern: '*.ts' }, result(output))).toBe('2+ files');
  });
});

describe('chips when every match was a filtered sensitive file', () => {
  it('stay silent so the notice row explains the empty listing', () => {
    expect(
      chipFor('Grep', { pattern: 'secret' }, result('No non-sensitive matches found\nFiltered 2 sensitive file(s): .env, secrets.json')),
    ).toBe('');
    expect(
      chipFor('Glob', { pattern: '**/.env*' }, result('No non-sensitive matches found (2 sensitive file(s) filtered).')),
    ).toBe('');
  });
});
