import { describe, expect, it, mock, spyOn } from 'bun:test';

import {
  CURSOR_MARKER,
  FAKE_CURSOR_END,
  FAKE_CURSOR_START,
  visibleWidth,
  type AutocompleteItem,
  type AutocompleteProvider,
  type AutocompleteSuggestions,
  type TUI,
} from '@moonshot-ai/pi-tui';

import { CustomEditor } from '#/tui/components/editor/custom-editor';
import { FileMentionProvider } from '#/tui/components/editor/file-mention-provider';
import { currentTheme } from '#/tui/theme';

function makeEditor(): CustomEditor {
  const tui = {
    requestRender: mock(),
    render: mock(() => []),
    terminal: { rows: 40, cols: 120 },
  } as unknown as TUI;
  return new CustomEditor(tui);
}

async function flushAutocomplete(): Promise<void> {
  // The editor serialises requests through `autocompleteRequestTask` and the
  // task itself awaits the provider, so two microtask ticks are not enough:
  // let the whole chain (including a zero-delay debounce timer) drain.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function providerReturning(items: AutocompleteItem[]): AutocompleteProvider {
  return {
    getSuggestions: mock(async () => ({ items, prefix: '/' })),
    applyCompletion: mock((lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol })),
  };
}

function providerRecordingForce(items: AutocompleteItem[]): {
  provider: AutocompleteProvider;
  calls: Array<{ force: boolean | undefined; text: string }>;
} {
  const calls: Array<{ force: boolean | undefined; text: string }> = [];
  const provider: AutocompleteProvider = {
    getSuggestions: mock(async (lines, cursorLine, cursorCol, options) => {
      const text = (lines[cursorLine] ?? '').slice(0, cursorCol);
      calls.push({ force: options?.force, text });
      return { items, prefix: text };
    }),
    applyCompletion: mock((lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol })),
  };
  return { provider, calls };
}

describe('CustomEditor autocomplete Escape handling', () => {
  it('escape closes a visible slash command menu without firing app-level escape', async () => {
    const editor = makeEditor();
    const onEscape = mock();
    editor.onEscape = onEscape;
    editor.setAutocompleteProvider(providerReturning([{ value: 'help', label: 'help' }]));

    editor.handleInput('/');
    await flushAutocomplete();

    expect(editor.isShowingAutocomplete()).toBe(true);

    editor.handleInput('\u001B');

    expect(editor.isShowingAutocomplete()).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
  });

  it('escape cancels an in-flight slash command menu request', async () => {
    const editor = makeEditor();
    const onEscape = mock();
    let resolveSuggestions: (items: AutocompleteItem[]) => void = () => {};
    const provider: AutocompleteProvider = {
      getSuggestions: mock(
        () =>
          new Promise<AutocompleteSuggestions | null>((resolve) => {
            resolveSuggestions = (items) => {
              resolve({ items, prefix: '/' });
            };
          }),
      ),
      applyCompletion: mock((lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol })),
    };
    editor.onEscape = onEscape;
    editor.setAutocompleteProvider(provider);

    editor.handleInput('/');
    await flushAutocomplete();
    editor.handleInput('\u001B');
    resolveSuggestions([{ value: 'help', label: 'help' }]);
    await flushAutocomplete();

    expect(editor.isShowingAutocomplete()).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
  });
});

describe('CustomEditor onNonEscapeInput', () => {
  it('fires for a printable key and not for a lone Escape', () => {
    const editor = makeEditor();
    const onNonEscapeInput = mock();
    editor.onNonEscapeInput = onNonEscapeInput;

    editor.handleInput('a');
    expect(onNonEscapeInput).toHaveBeenCalledTimes(1);

    editor.handleInput('\u001B');
    expect(onNonEscapeInput).toHaveBeenCalledTimes(1);
  });

  it('fires for control keys so they break a pending double-Esc', () => {
    const editor = makeEditor();
    const onNonEscapeInput = mock();
    editor.onNonEscapeInput = onNonEscapeInput;

    editor.handleInput('\u0003');
    expect(onNonEscapeInput).toHaveBeenCalledTimes(1);
  });
});

describe('CustomEditor slash argument completion refresh', () => {
  it('reopens /add-dir directory completions after tab completion and entering slash', async () => {
    const editor = makeEditor();
    const provider = new FileMentionProvider(
      [
        {
          name: 'add-dir',
          description: 'Add directory',
          getArgumentCompletions: (prefix) =>
            prefix === '/' ? [{ value: '/tmp/shared/', label: 'shared/' }] : null,
        },
      ],
      process.cwd(),
      null,
    );
    editor.setAutocompleteProvider(provider);

    for (const char of '/add-dir ') {
      editor.handleInput(char);
    }
    await flushAutocomplete();

    editor.handleInput('/');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();

    expect(editor.getText()).toBe('/add-dir /');
    expect(editor.isShowingAutocomplete()).toBe(true);
  });

  it('reopens the next directory level after tab-accepting a directory', async () => {
    const editor = makeEditor();
    const provider = new FileMentionProvider(
      [
        {
          name: 'add-dir',
          description: 'Add directory',
          getArgumentCompletions: (prefix) => {
            if (prefix === '/') return [{ value: '/tmp/shared/', label: 'shared/' }];
            if (prefix === '/tmp/shared/')
              return [{ value: '/tmp/shared/child/', label: 'child/' }];
            return null;
          },
        },
      ],
      process.cwd(),
      null,
    );
    editor.setAutocompleteProvider(provider);

    for (const char of '/add-dir ') {
      editor.handleInput(char);
    }
    await flushAutocomplete();

    editor.handleInput('/');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();
    expect(editor.isShowingAutocomplete()).toBe(true);

    editor.handleInput('\t');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();

    expect(editor.getText()).toBe('/add-dir /tmp/shared/');
    expect(editor.isShowingAutocomplete()).toBe(true);
  });
});

describe('CustomEditor slash command name Tab-accept', () => {
  it('reopens subcommand completions after Tab-accepting a slash command name', async () => {
    const editor = makeEditor();
    const provider = new FileMentionProvider(
      [
        {
          name: 'goal',
          description: 'Manage goals',
          getArgumentCompletions: (prefix) =>
            prefix === ''
              ? [
                  { value: 'status', label: 'status' },
                  { value: 'pause', label: 'pause' },
                ]
              : null,
        },
      ],
      process.cwd(),
      null,
    );
    editor.setAutocompleteProvider(provider);

    for (const char of '/go') {
      editor.handleInput(char);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();
    expect(editor.isShowingAutocomplete()).toBe(true);

    editor.handleInput('\t');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();

    expect(editor.getText()).toBe('/goal ');
    expect(editor.isShowingAutocomplete()).toBe(true);
  });

  it('does not fall back to file completions for a command without subcommands', async () => {
    const editor = makeEditor();
    const provider = new FileMentionProvider(
      [
        {
          name: 'compact',
          description: 'Compact context',
        },
      ],
      process.cwd(),
      null,
    );
    editor.setAutocompleteProvider(provider);

    for (const char of '/comp') {
      editor.handleInput(char);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();
    expect(editor.isShowingAutocomplete()).toBe(true);

    editor.handleInput('\t');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushAutocomplete();

    expect(editor.getText()).toBe('/compact ');
    expect(editor.isShowingAutocomplete()).toBe(false);
  });
});

describe('CustomEditor @ mention completion refresh', () => {
  it('reopens the next directory level after tab-accepting an @ directory', async () => {
    const editor = makeEditor();
    const provider: AutocompleteProvider = {
      getSuggestions: mock(
        async (
          lines: string[],
          cursorLine: number,
          cursorCol: number,
        ): Promise<AutocompleteSuggestions> => {
          const text = (lines[cursorLine] ?? '').slice(0, cursorCol);
          if (text === '@') {
            return { items: [{ value: '@shared/', label: 'shared/' }], prefix: '@' };
          }
          if (text === '@shared/') {
            return { items: [{ value: '@shared/child/', label: 'child/' }], prefix: '@shared/' };
          }
          return { items: [], prefix: '' };
        },
      ),
      applyCompletion: mock(
        (
          lines: string[],
          cursorLine: number,
          cursorCol: number,
          item: AutocompleteItem,
          prefix: string,
        ) => {
          const line = lines[cursorLine] ?? '';
          const beforePrefix = line.slice(0, cursorCol - prefix.length);
          const afterCursor = line.slice(cursorCol);
          const newLine = beforePrefix + item.value + afterCursor;
          const newLines = [...lines];
          newLines[cursorLine] = newLine;
          return {
            lines: newLines,
            cursorLine,
            cursorCol: beforePrefix.length + item.value.length,
          };
        },
      ),
    };
    editor.setAutocompleteProvider(provider);

    editor.handleInput('@');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flushAutocomplete();
    expect(editor.isShowingAutocomplete()).toBe(true);

    editor.handleInput('\t');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flushAutocomplete();

    expect(editor.getText()).toBe('@shared/');
    expect(editor.isShowingAutocomplete()).toBe(true);
  });
});

describe('CustomEditor Tab key handling', () => {
  it('does not open autocomplete when Tab is pressed with the dropdown closed', async () => {
    const editor = makeEditor();
    const provider = providerReturning([{ value: '@src/file.ts', label: 'file.ts' }]);
    editor.setAutocompleteProvider(provider);

    editor.handleInput('\t');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flushAutocomplete();

    expect(provider.getSuggestions).not.toHaveBeenCalled();
    expect(editor.isShowingAutocomplete()).toBe(false);


    const prediction = '请继续修复这个很长的 English prompt prediction，不要截断原文\n第二行也要保留';
    editor.focused = true;
    editor.setPromptPrediction(prediction);
    editor.setPromptPredictionPlaceholder(() => prediction);
    const rendered = editor.render(24);
    const output = rendered.join('\n');
    const muted = currentTheme.fg('textDim', 'x').split('x')[0]!;
    expect(rendered.every((line) => visibleWidth(line) <= 24)).toBe(true);
    expect(output).toContain('…');
    expect(output).toContain(muted);
    expect(output).toContain(CURSOR_MARKER);
    expect(output.indexOf(CURSOR_MARKER)).toBeLessThan(output.indexOf('请继续'));
    expect(output).toContain('第二行也要保留');
    expect(editor.acceptPromptPrediction()).toBe(true);
    expect(editor.getText()).toBe(prediction);
    expect(editor.getPromptPrediction()).toBeUndefined();
  });
});

describe('CustomEditor slash argument hint', () => {
  const stripAnsi = (s: string): string => s.replaceAll(/\u001B\[[0-9;]*m/g, '');

  it('renders the argument hint after a command with a trailing space', () => {
    const editor = makeEditor();
    editor.setArgumentHints(new Map([['add-dir', '[list] | <path>']]));

    for (const char of '/add-dir ') {
      editor.handleInput(char);
    }

    const plain = editor.render(90).map(stripAnsi).join('\n');
    expect(plain).toContain('[list] | <path>');
  });

  it('renders the argument hint after a command without a trailing space', () => {
    const editor = makeEditor();
    editor.setArgumentHints(new Map([['add-dir', '[list] | <path>']]));

    for (const char of '/add-dir') {
      editor.handleInput(char);
    }

    const plain = editor.render(90).map(stripAnsi).join('\n');
    expect(plain).toContain('[list] | <path>');
  });

  it('preserves hardware cursor marker, fake cursor, and exact line width with an argument hint', () => {
    const editor = makeEditor();
    editor.focused = true;
    editor.setArgumentHints(new Map([['find', '[query]']]));

    for (const input of ['/find', '/find ']) {
      editor.setText(input);
      const rendered = editor.render(60);
      const contentLine = rendered[1] as string;

      expect(rendered.every((line) => visibleWidth(line) === 60)).toBe(true);
      expect(contentLine).toContain(CURSOR_MARKER);
      expect(contentLine).toContain(`${FAKE_CURSOR_START} ${FAKE_CURSOR_END}`);
      const markerIdx = contentLine.indexOf(CURSOR_MARKER);
      expect(visibleWidth(contentLine.slice(0, markerIdx))).toBe(4 + input.length);
      expect(contentLine.indexOf(FAKE_CURSOR_END)).toBeLessThan(contentLine.indexOf('[query]'));
    }
  });

  it('hides the hint once an argument is typed', () => {
    const editor = makeEditor();
    editor.setArgumentHints(new Map([['add-dir', '[list] | <path>']]));

    for (const char of '/add-dir foo') {
      editor.handleInput(char);
    }

    const plain = editor.render(90).map(stripAnsi).join('\n');
    expect(plain).not.toContain('[list] | <path>');
  });

  it('does not render a hint for an unknown command', () => {
    const editor = makeEditor();
    editor.setArgumentHints(new Map([['add-dir', '[list] | <path>']]));

    for (const char of '/unknown ') {
      editor.handleInput(char);
    }

    const plain = editor.render(90).map(stripAnsi).join('\n');
    expect(plain).not.toContain('[list] | <path>');
  });

  it('does not render the argument hint in bash mode', () => {
    const editor = makeEditor();
    editor.setArgumentHints(new Map([['add-dir', '[list] | <path>']]));
    editor.inputMode = 'bash';

    for (const char of '/add-dir') {
      editor.handleInput(char);
    }

    const plain = editor.render(90).map(stripAnsi).join('\n');
    expect(plain).not.toContain('[list] | <path>');
  });

  it('does not highlight the slash token in bash mode', () => {
    const editor = makeEditor();
    editor.inputMode = 'bash';

    for (const char of '/add-dir') {
      editor.handleInput(char);
    }

    const contentLine = editor.render(90)[1] ?? '';
    const tokenIdx = contentLine.indexOf('/add-dir');
    expect(tokenIdx).toBeGreaterThan(-1);
    // Prompt mode wraps `/add-dir` in a primary-colour ANSI sequence; in bash
    // mode the token is plain text, so the byte right before it is a space.
    expect(contentLine[tokenIdx - 1]).toBe(' ');
  });
});

describe('CustomEditor slash menu description wrapping', () => {
  const stripAnsi = (s: string): string => s.replaceAll(/\u001B\[[0-9;]*m/g, '');

  it('wraps long slash command descriptions to at most two lines with an ellipsis', async () => {
    const editor = makeEditor();
    const description = 'word '.repeat(60).trim();
    editor.setAutocompleteProvider(
      providerReturning([{ value: 'deep', label: 'deep', description }]),
    );

    editor.handleInput('/');
    await flushAutocomplete();

    const plain = editor.render(90).map(stripAnsi);
    const descriptionLines = plain.filter((line) => line.includes('word'));
    expect(descriptionLines).toHaveLength(2);
    expect(descriptionLines[1]).toContain('…');
  });

  it('keeps non-slash autocomplete descriptions on a single line', async () => {
    const editor = makeEditor();
    const description = 'path '.repeat(60).trim();
    const provider: AutocompleteProvider = {
      getSuggestions: mock(async () => ({
        items: [{ value: '@src/file.ts', label: 'file.ts', description }],
        prefix: '@f',
      })),
      applyCompletion: mock((lines, cursorLine, cursorCol) => ({
        lines,
        cursorLine,
        cursorCol,
      })),
    };
    editor.setAutocompleteProvider(provider);

    editor.handleInput('@');
    // @-mention requests are debounced (20ms), unlike slash menus.
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flushAutocomplete();

    const plain = editor.render(90).map(stripAnsi);
    const descriptionLines = plain.filter((line) => line.includes('path'));
    expect(descriptionLines).toHaveLength(1);
    expect(plain.join('\n')).not.toContain('…');
  });
});

describe('CustomEditor Kitty key release handling', () => {
  it('ignores Kitty key release events instead of inserting their CSI-u payload', () => {
    const editor = makeEditor();

    editor.handleInput('\u001B[47;1:3u');
    editor.handleInput('\u001B[110;1:3u');

    expect(editor.getText()).toBe('');
  });
});

describe('CustomEditor paste marker expansion', () => {
  const PASTE_START = '\u001B[200~';
  const PASTE_END = '\u001B[201~';

  function simulateLargePaste(editor: CustomEditor, content: string): void {
    editor.handleInput(`${PASTE_START}${content}${PASTE_END}`);
  }

  it('expands paste marker when bracketed paste arrives while cursor is on marker', () => {
    const editor = makeEditor();
    const longText = 'line\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, longText);

    expect(editor.getText()).toMatch(/\[paste #1 \+15 lines\]/);

    simulateLargePaste(editor, 'anything');

    expect(editor.getText()).not.toContain('[paste #');
    expect(editor.getText()).toContain(longText);
  });

  it('does not expand when cursor is not on a paste marker', () => {
    const editor = makeEditor();
    const longText = 'line\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, longText);

    editor.handleInput('hello');

    const textBefore = editor.getText();
    expect(textBefore).toContain('[paste #1');
    expect(textBefore).toContain('hello');

    const anotherLong = 'other\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, anotherLong);

    expect(editor.getText()).toContain('[paste #1');
    expect(editor.getText()).toContain('[paste #2');
  });

  it('expands only the marker under cursor when multiple markers exist', () => {
    const editor = makeEditor();
    const text1 = 'first\n'.repeat(15).trimEnd();
    const text2 = 'second\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, text1);
    editor.handleInput(' ');
    simulateLargePaste(editor, text2);

    expect(editor.getText()).toContain('[paste #1');
    expect(editor.getText()).toContain('[paste #2');

    simulateLargePaste(editor, 'anything');

    expect(editor.getText()).toContain('[paste #1');
    expect(editor.getText()).not.toContain('[paste #2');
    expect(editor.getText()).toContain(text2);
  });

  it('handles Ctrl+V expansion when cursor is on marker', () => {
    const editor = makeEditor();
    editor.onPasteImage = mock(async () => false);
    const longText = 'line\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, longText);

    expect(editor.getText()).toMatch(/\[paste #1/);

    editor.handleInput(process.platform === 'win32' ? '\u001Bv' : '\u0016');

    expect(editor.getText()).not.toContain('[paste #');
    expect(editor.getText()).toContain(longText);
  });

  it('can re-expand after undo restores the marker', () => {
    const editor = makeEditor();
    const longText = 'line\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, longText);

    const markerText = editor.getText();
    expect(markerText).toMatch(/\[paste #1/);

    simulateLargePaste(editor, 'anything');
    expect(editor.getText()).toContain(longText);

    // Undo (Ctrl+-) restores both the marker text and its paste-registry entry.
    editor.handleInput('\u001B[45;5u');
    expect(editor.getText()).toContain('[paste #1');

    simulateLargePaste(editor, 'anything');
    expect(editor.getText()).not.toContain('[paste #');
    expect(editor.getText()).toContain(longText);
  });

  it('suppresses multi-chunk bracketed paste data after marker expansion', () => {
    const editor = makeEditor();
    const longText = 'line\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, longText);

    editor.handleInput(`${PASTE_START}chunk1`);
    editor.handleInput(`chunk2${PASTE_END}`);

    expect(editor.getText()).not.toContain('chunk1');
    expect(editor.getText()).not.toContain('chunk2');
    expect(editor.getText()).toContain(longText);
  });

  it('handles paste-end sequence split across chunks', () => {
    const editor = makeEditor();
    const longText = 'line\n'.repeat(15).trimEnd();
    simulateLargePaste(editor, longText);

    // Split: PASTE_START in chunk 1, paste-end split across chunk 2 and 3
    editor.handleInput(`${PASTE_START}data`);
    editor.handleInput('\u001B[20');
    editor.handleInput('1~');

    expect(editor.getText()).toContain(longText);
    expect(editor.getText()).not.toContain('data');

    // Verify editor is not stuck — next keystrokes should work normally
    editor.handleInput('x');
    expect(editor.getText()).toContain('x');
  });

  it('falls back to the text paste path when the image paste handler rejects', async () => {
    const editor = makeEditor();
    const onTextPaste = mock();
    editor.onTextPaste = onTextPaste;
    editor.onPasteImage = mock(async () => {
      throw new Error('clipboard backend broken');
    });

    // Regression: a rejecting onPasteImage must not leak an unhandled
    // rejection — the CLI's crash path turns those into a silent exit.
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      editor.handleInput(process.platform === 'win32' ? '\u001Bv' : '\u0016');
      await new Promise((resolve) => {
        setImmediate(resolve);
      });

      expect(onTextPaste).toHaveBeenCalledTimes(1);
      expect(rejections).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });
});

describe('CustomEditor shortcut telemetry hooks', () => {
  it('reports undo shortcuts before delegating to the base editor', () => {
    const editor = makeEditor();
    const onUndo = mock();
    editor.onUndo = onUndo;

    editor.handleInput('a');
    editor.handleInput('\u001F');

    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('invokes onOptimizePrompt on Ctrl+P without changing the draft', () => {
    const editor = makeEditor();
    const onOptimizePrompt = mock();
    editor.onOptimizePrompt = onOptimizePrompt;
    editor.setText('fix the parser');
    const cursor = editor.getCursor();

    editor.handleInput('\u0010');

    expect(onOptimizePrompt).toHaveBeenCalledTimes(1);
    expect(editor.getText()).toBe('fix the parser');
    expect(editor.getCursor()).toEqual(cursor);
  });

  it('leaves Ctrl+P to the editor default when no optimizer is wired', () => {
    const editor = makeEditor();
    const baseline = makeEditor();
    for (const instance of [editor, baseline]) instance.setText('first\nsecond');
    editor.handleInput('\u0010');
    baseline.handleInput('\u0010');
    expect(editor.getText()).toBe(baseline.getText());
  });

  it('marks the border as busy while a rewrite is in flight', () => {
    const editor = makeEditor();
    editor.setText('fix the parser');

    const idle = editor.render(60).join('\n');
    editor.optimizing = true;
    const busy = editor.render(60).join('\n');

    expect(busy).not.toBe(idle);
    // The top border carries a label naming what is happening, so the wait is
    // legible rather than just a colour change.
    expect(busy).toContain('rewriting prompt');
    expect(idle).not.toContain('rewriting prompt');
  });

  it('keeps the busy border even if the host repaints the border colour', () => {
    const editor = makeEditor();
    editor.setText('fix the parser');
    editor.optimizing = true;

    // Typing during the rewrite runs the host's border-highlight update, which
    // reassigns `borderColor`. The busy flag lives on the editor precisely so
    // that repaint cannot wipe the signal.
    editor.borderColor = (s: string) => s;
    expect(editor.render(60).join('\n')).toContain('rewriting prompt');
  });

  it('drops the busy label and returns to its own border once cleared', () => {
    const editor = makeEditor();
    editor.setText('fix the parser');
    const idle = editor.render(60).join('\n');
    editor.optimizing = true;
    editor.render(60);
    editor.optimizing = false;

    expect(editor.render(60).join('\n')).toBe(idle);
  });

  it('routes a raw key to the status strip ahead of the normalized mapping', () => {
    // `StatusSurfaceKey` carries no printable text, so a panel with an active
    // inline input (an approval's rejection reason) receives the key here and
    // the editor leaves the draft alone.
    const editor = makeEditor();
    const onStatusSurfaceRawInput = mock().mockReturnValue(true);
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceRawInput = onStatusSurfaceRawInput;
    editor.onStatusSurfaceKey = onStatusSurfaceKey;

    editor.handleInput('r');

    expect(onStatusSurfaceRawInput).toHaveBeenCalledWith('r');
    expect(editor.getText()).toBe('');
    // The raw channel answers first; a consumed key never reaches the mapping.
    expect(onStatusSurfaceKey).not.toHaveBeenCalled();

    // A key the mapping *would* claim — `3` is `digit3` — still goes raw while
    // the panel's inline input is up, which is what makes the ordering (raw
    // before `statusSurfaceKeyOf`) load-bearing.
    editor.handleInput('3');
    expect(onStatusSurfaceRawInput).toHaveBeenCalledWith('3');
    expect(onStatusSurfaceKey).not.toHaveBeenCalled();
    expect(editor.getText()).toBe('');
  });

  it('routes Ctrl+E through the raw channel, which has no normalized key', () => {
    const editor = makeEditor();
    const onStatusSurfaceRawInput = mock().mockReturnValue(true);
    editor.onStatusSurfaceRawInput = onStatusSurfaceRawInput;

    editor.handleInput('\u0005');

    expect(onStatusSurfaceRawInput).toHaveBeenCalledWith('\u0005');
  });

  it('leaves the key to the editor when the raw channel rejects it', () => {
    const editor = makeEditor();
    editor.onStatusSurfaceRawInput = mock().mockReturnValue(false);
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceKey = onStatusSurfaceKey;

    editor.handleInput('r');

    expect(onStatusSurfaceKey).not.toHaveBeenCalled();
    expect(editor.getText()).toBe('r');
  });

  it('routes Ctrl+T to the status strip as a fold toggle', () => {
    const editor = makeEditor();
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceKey = onStatusSurfaceKey;

    editor.handleInput('\u0014');

    expect(onStatusSurfaceKey).toHaveBeenCalledWith('toggle');
  });

  it.each(['\u000E', '\u001B[110;5u'] as const)(
    'toggles Updates focus on %j without changing the draft',
    (key) => {
      const editor = makeEditor();
      const onStatusSurfaceKey = mock().mockReturnValue(true);
      editor.onStatusSurfaceKey = onStatusSurfaceKey;
      editor.setText('draft\nsecond line');
      const cursor = editor.getCursor();
      editor.handleInput(key);
      expect(onStatusSurfaceKey).toHaveBeenCalledWith('focus');
      expect(editor.getText()).toBe('draft\nsecond line');
      expect(editor.getCursor()).toEqual(cursor);
    },
  );

  it.each([
    ['\u001B[D', 'left'],
    ['\u001B[C', 'right'],
    ['\u001B[A', 'up'],
    ['\u001B[B', 'down'],
    ['\u001B', 'escape'],
    ['\r', 'enter'],
  ] as const)('routes %j to the focused region as %s', (key, panelKey) => {
    const editor = makeEditor();
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceKey = onStatusSurfaceKey;
    editor.onStatusSurfaceFocused = () => true;
    editor.setText('draft');
    editor.handleInput(key);
    expect(onStatusSurfaceKey).toHaveBeenCalledWith(panelKey);
    expect(editor.getText()).toBe('draft');
  });

  it.each([
    ['1', 'digit1'],
    ['5', 'digit5'],
    ['9', 'digit9'],
  ] as const)('routes the %s key to the focused region as %s', (key, panelKey) => {
    const editor = makeEditor();
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceKey = onStatusSurfaceKey;
    editor.setText('draft');
    editor.handleInput(key);
    expect(onStatusSurfaceKey).toHaveBeenCalledWith(panelKey);
    expect(editor.getText()).toBe('draft');
  });

  it('routes a Kitty-encoded digit the same way as a bare one', () => {
    const editor = makeEditor();
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceKey = onStatusSurfaceKey;
    editor.setText('draft');
    // Kitty's disambiguate flag sends `1` as CSI-u.
    editor.handleInput('\u001B[49u');
    expect(onStatusSurfaceKey).toHaveBeenCalledWith('digit1');
    expect(editor.getText()).toBe('draft');
  });

  it('leaves a digit to the editor when no region consumes it', () => {
    const editor = makeEditor();
    const baseline = makeEditor();
    editor.onStatusSurfaceKey = () => false;
    for (const instance of [editor, baseline]) instance.setText('draft');
    editor.handleInput('7');
    baseline.handleInput('7');
    expect(editor.getText()).toBe(baseline.getText());
  });

  it('leaves Enter to the editor when no region consumes it', () => {
    const editor = makeEditor();
    const baseline = makeEditor();
    editor.onStatusSurfaceKey = () => false;
    for (const instance of [editor, baseline]) instance.setText('draft');
    editor.handleInput('\r');
    baseline.handleInput('\r');
    expect(editor.getText()).toBe(baseline.getText());
  });

  it.each(['\u001B[D', '\u001B[A', '\u001B'] as const)(
    'leaves %j to autocomplete even when the Updates panel is focused',
    (key) => {
      const editor = makeEditor();
      const onStatusSurfaceKey = mock();
      editor.onStatusSurfaceKey = onStatusSurfaceKey;
      const internals = editor as unknown as { cancelAutocompleteActivity: () => void };
      const cancelAutocomplete = spyOn(internals, 'cancelAutocompleteActivity');
      cancelAutocomplete.mockImplementation(() => {});
      spyOn(editor, 'hasAutocompleteActivity').mockReturnValue(true);
      editor.setText('/rev');
      editor.handleInput(key);
      expect(onStatusSurfaceKey).not.toHaveBeenCalled();
      if (key === '\u001B') expect(cancelAutocomplete).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['1', 'digit1'],
    ['5', 'digit5'],
    ['9', 'digit9'],
  ] as const)('routes the %s key to the focused region as %s', (key, panelKey) => {
    const editor = makeEditor();
    const onStatusSurfaceKey = mock().mockReturnValue(true);
    editor.onStatusSurfaceKey = onStatusSurfaceKey;
    editor.setText('draft');
    editor.handleInput(key);
    expect(onStatusSurfaceKey).toHaveBeenCalledWith(panelKey);
    expect(editor.getText()).toBe('draft');
  });

  it('keeps the original editor bindings when Updates paging is unavailable', () => {
    const editor = makeEditor();
    const baseline = makeEditor();
    editor.onStatusSurfaceKey = () => false;
    for (const instance of [editor, baseline]) instance.setText('first\nsecond');
    for (const key of ['\u0010', '\u000E']) {
      editor.handleInput(key);
      baseline.handleInput(key);
      expect(editor.getCursor()).toEqual(baseline.getCursor());
      expect(editor.getText()).toBe(baseline.getText());
    }
  });
});

describe('CustomEditor bash mode border label', () => {
  const stripAnsi = (s: string): string => s.replaceAll(/\u001B\[[0-9;]*m/g, '');

  it('shows "! shell mode" on the top border in bash mode', () => {
    const editor = makeEditor();
    editor.inputMode = 'bash';
    const top = stripAnsi(editor.render(90)[0] ?? '');
    expect(top.startsWith('╭')).toBe(true);
    expect(top).toContain('! shell mode');
    expect(top.endsWith('╮')).toBe(true);
  });

  it('does not show the shell mode label in prompt mode', () => {
    const editor = makeEditor();
    const top = stripAnsi(editor.render(90)[0] ?? '');
    expect(top).not.toContain('! shell mode');
  });

  it('keeps the top border at full width when the label is present', () => {
    const editor = makeEditor();
    editor.inputMode = 'bash';
    const width = 90;
    const top = stripAnsi(editor.render(width)[0] ?? '');
    expect(top).toHaveLength(width);
  });
});

describe('CustomEditor bash mode via paste', () => {
  const PASTE_START = '\u001B[200~';
  const PASTE_END = '\u001B[201~';

  it('enters bash mode and strips the leading ! when !cmd is pasted into an empty prompt', () => {
    const editor = makeEditor();
    const modes: Array<'prompt' | 'bash'> = [];
    editor.onInputModeChange = (mode) => modes.push(mode);

    editor.handleInput(`${PASTE_START}!ls${PASTE_END}`);

    expect(editor.inputMode).toBe('bash');
    expect(editor.getText()).toBe('ls');
    expect(modes).toEqual(['bash']);
  });

  it('enters bash mode on a bare pasted ! with an empty buffer', () => {
    const editor = makeEditor();
    editor.handleInput(`${PASTE_START}!${PASTE_END}`);

    expect(editor.inputMode).toBe('bash');
    expect(editor.getText()).toBe('');
  });

  it('does not enter bash mode when pasting !cmd into a non-empty prompt', () => {
    const editor = makeEditor();
    editor.handleInput('hello');
    editor.handleInput(`${PASTE_START}!ls${PASTE_END}`);

    expect(editor.inputMode).toBe('prompt');
    expect(editor.getText()).toContain('hello');
    expect(editor.getText()).toContain('!ls');
  });

  it('does not enter bash mode for a pasted command without a leading !', () => {
    const editor = makeEditor();
    editor.handleInput(`${PASTE_START}ls${PASTE_END}`);

    expect(editor.inputMode).toBe('prompt');
    expect(editor.getText()).toBe('ls');
  });

  it('keeps the typed ! behaviour (bash mode, empty buffer)', () => {
    const editor = makeEditor();
    editor.handleInput('!');

    expect(editor.inputMode).toBe('bash');
    expect(editor.getText()).toBe('');
  });

  it('enters bash mode on a CSI-u encoded ! keystroke (Kitty/VSCode terminals)', () => {
    const editor = makeEditor();
    editor.handleInput('\u001B[33u');

    expect(editor.inputMode).toBe('bash');
    expect(editor.getText()).toBe('');
  });
});

describe('CustomEditor bash mode file completion', () => {
  it('triggers file completion (force:true) for a leading / in bash mode, not the slash menu', async () => {
    const editor = makeEditor();
    const { provider, calls } = providerRecordingForce([{ value: 'auto', label: 'auto' }]);
    editor.setAutocompleteProvider(provider);
    editor.inputMode = 'bash';

    editor.handleInput('/');
    await flushAutocomplete();

    expect(calls).toContainEqual(expect.objectContaining({ force: true, text: '/' }));
    expect(editor.isShowingAutocomplete()).toBe(true);
  });

  it('triggers file completion (force:true) for an inline / in bash mode', async () => {
    const editor = makeEditor();
    const { provider, calls } = providerRecordingForce([{ value: 'etc', label: 'etc' }]);
    editor.setAutocompleteProvider(provider);
    editor.inputMode = 'bash';

    for (const char of 'ls /') {
      editor.handleInput(char);
    }
    await flushAutocomplete();

    expect(calls).toContainEqual(expect.objectContaining({ force: true, text: 'ls /' }));
    expect(editor.isShowingAutocomplete()).toBe(true);
  });

  it('keeps force:false (slash menu) for a leading / in prompt mode', async () => {
    const editor = makeEditor();
    const { provider, calls } = providerRecordingForce([{ value: 'help', label: 'help' }]);
    editor.setAutocompleteProvider(provider);
    // inputMode defaults to 'prompt'

    editor.handleInput('/');
    await flushAutocomplete();

    expect(calls).toContainEqual(expect.objectContaining({ force: false, text: '/' }));
    expect(editor.isShowingAutocomplete()).toBe(true);
  });

  it('never falls back to force:false for a slash-shaped command in bash mode', async () => {
    const editor = makeEditor();
    const { provider, calls } = providerRecordingForce([{ value: 'list', label: 'list' }]);
    editor.setAutocompleteProvider(provider);
    editor.inputMode = 'bash';

    for (const char of '/add-dir ') {
      editor.handleInput(char);
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flushAutocomplete();

    // A force:false request would let pi-tui's own slash-command handling pop
    // up subcommand completions for `/add-dir `. Bash mode must only ever
    // request force:true path completion.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.force === true)).toBe(true);
  });
});

describe('CustomEditor drag & drop image path', () => {
  it('attaches a quoted image path and consumes the input', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('"C:\\Users\\me\\img.png"');

    expect(onPasteMediaPath).toHaveBeenCalledWith('C:\\Users\\me\\img.png');
    expect(editor.getText()).toBe('');
  });

  it('attaches a bare image path without quotes', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('C:\\Users\\me\\img.png');
    expect(onPasteMediaPath).toHaveBeenCalledWith('C:\\Users\\me\\img.png');
    expect(editor.getText()).toBe('');
  });

  it('attaches a POSIX image path', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('/home/user/img.png');
    expect(onPasteMediaPath).toHaveBeenCalledWith('/home/user/img.png');
  });

  it('routes a PDF path to the media handler', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('C:\\Users\\me\\report.pdf');

    expect(onPasteMediaPath).toHaveBeenCalledWith('C:\\Users\\me\\report.pdf');
    expect(editor.getText()).toBe('');
  });

  it('leaves non-image input as plain text', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('hello world');
    expect(onPasteMediaPath).not.toHaveBeenCalled();
    expect(editor.getText()).toBe('hello world');
  });

  it('leaves a non-image extension as plain text', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('C:\\Users\\me\\notes.txt');
    expect(onPasteMediaPath).not.toHaveBeenCalled();
    expect(editor.getText()).toBe('C:\\Users\\me\\notes.txt');
  });

  it('leaves an unquoted path with spaces as plain text', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => true);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('C:\\Users\\me\\My Image.png');
    expect(onPasteMediaPath).not.toHaveBeenCalled();
    expect(editor.getText()).toBe('C:\\Users\\me\\My Image.png');
  });

  it('falls through to text insertion when the handler rejects the path', () => {
    const editor = makeEditor();
    const onPasteMediaPath = mock(() => false);
    editor.onPasteMediaPath = onPasteMediaPath;

    editor.handleInput('C:\\Users\\me\\img.png');
    expect(onPasteMediaPath).toHaveBeenCalledWith('C:\\Users\\me\\img.png');
    expect(editor.getText()).toBe('C:\\Users\\me\\img.png');
  });
});

describe('bare arrows and the status strip', () => {
  function withStrip(editor: CustomEditor, focused: () => boolean): string[] {
    const stripKeys: string[] = [];
    editor.onStatusSurfaceFocused = focused;
    editor.onStatusSurfaceKey = (key) => {
      stripKeys.push(key);
      return true;
    };
    return stripKeys;
  }

  it('keeps the bare arrows for the editor when no region is focused', () => {
    const editor = makeEditor();
    const stripKeys = withStrip(editor, () => false);

    editor.handleInput('\x1b[B');
    editor.handleInput('\x1b[A');

    expect(stripKeys).toEqual([]);
  });

  it('hands the bare arrows to the strip when a region is focused', () => {
    const editor = makeEditor();
    const stripKeys = withStrip(editor, () => true);

    editor.handleInput('\x1b[B');
    editor.handleInput('\x1b[A');

    expect(stripKeys).toEqual(['down', 'up']);
  });

  it('still scrolls the strip with shift+arrows while unfocused', () => {
    const editor = makeEditor();
    const stripKeys = withStrip(editor, () => false);

    editor.handleInput('\x1b[1;2B');
    editor.handleInput('\x1b[1;2A');

    expect(stripKeys).toEqual(['down', 'up']);
  });
});

describe('CustomEditor alternate submit keys', () => {
  const CTRL_ENTER = '\u001B[13;5u';
  const CTRL_Q = '\u0011';
  const SUPER_ENTER = '\u001B[13;9u';

  function submitting(editor: CustomEditor): Array<readonly [string, string]> {
    const submits: Array<readonly [string, string]> = [];
    editor.onSubmit = (text) => {
      submits.push([text, editor.submitKey]);
    };
    return submits;
  }

  it.each([
    ['\r', 'enter'],
    [CTRL_ENTER, 'mod-enter'],
    ['\u001B[27;5;13~', 'mod-enter'],
    [SUPER_ENTER, 'mod-enter'],
    ['\u001B[27;9;13~', 'mod-enter'],
    [CTRL_Q, 'ctrl-q'],
    ['\u001B[113;5u', 'ctrl-q'],
    ['\u001B[81;69u', 'ctrl-q'],
  ])('submits %j tagged as %s', (data, key) => {
    const editor = makeEditor();
    const submits = submitting(editor);
    editor.setText('look here');

    editor.handleInput(data);

    expect(submits).toEqual([['look here', key]]);
    expect(editor.getText()).toBe('');
    expect(editor.submitKey).toBe('enter');
  });

  it('tags the next plain Enter as enter after an alternate submit', () => {
    const editor = makeEditor();
    const submits = submitting(editor);

    editor.setText('first');
    editor.handleInput(CTRL_Q);
    editor.setText('second');
    editor.handleInput('\r');

    expect(submits).toEqual([
      ['first', 'ctrl-q'],
      ['second', 'enter'],
    ]);
  });

  it.each(['\n', '\u001B\r'])('keeps %j inserting a newline', (data) => {
    const editor = makeEditor();
    const submits = submitting(editor);
    editor.setText('line');

    editor.handleInput(data);

    expect(submits).toEqual([]);
    expect(editor.getText()).toBe('line\n');
  });

  it.each([CTRL_ENTER, SUPER_ENTER, CTRL_Q])(
    'turns %j after a trailing backslash into a newline',
    (data) => {
      const editor = makeEditor();
      const submits = submitting(editor);
      editor.setText('line\\');

      editor.handleInput(data);

      expect(submits).toEqual([]);
      expect(editor.getText()).toBe('line\n');
    },
  );

  it.each([CTRL_ENTER, SUPER_ENTER, CTRL_Q])(
    'inserts a newline for %j inside a paste burst',
    (data) => {
      const editor = makeEditor();
      const submits = submitting(editor);

      for (const char of 'pasted text') editor.handleInput(char);
      editor.handleInput(data);

      expect(submits).toEqual([]);
      expect(editor.getText()).toBe('pasted text\n');
    },
  );

  it('accepts an open slash menu the same way Enter does', async () => {
    const run = async (data: string) => {
      const editor = makeEditor();
      const submits = submitting(editor);
      editor.setAutocompleteProvider(providerReturning([{ value: 'help', label: 'help' }]));
      editor.handleInput('/');
      await flushAutocomplete();
      expect(editor.isShowingAutocomplete()).toBe(true);
      editor.handleInput(data);
      return { text: editor.getText(), submits: submits.map(([text]) => text) };
    };

    expect(await run(CTRL_ENTER)).toEqual(await run('\r'));
  });

  it('holds Ctrl-Q behind an in-flight image paste and submits it afterwards', async () => {
    const editor = makeEditor();
    const submits = submitting(editor);
    let resolvePaste!: (handled: boolean) => void;
    editor.onPasteImage = () =>
      new Promise<boolean>((resolve) => {
        resolvePaste = (handled) => {
          editor.insertTextAtCursor?.('[image #1 (1×1)] ');
          resolve(handled);
        };
      });

    editor.handleInput(process.platform === 'win32' ? '\u001Bv' : '\u0016');
    editor.handleInput('hello');
    editor.handleInput(CTRL_Q);
    expect(submits).toEqual([]);

    resolvePaste(true);
    await new Promise((resolve) => setImmediate(resolve));

    expect(submits).toEqual([['[image #1 (1×1)] hello', 'ctrl-q']]);
  });
});
