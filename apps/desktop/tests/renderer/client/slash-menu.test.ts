import { describe, expect, it } from 'vitest';
import { nextTick, ref, type Ref } from 'vue';
import type { AppSkill } from '../../../src/renderer/core/api';
import { useSlashMenu } from '../../../src/renderer/client/composables';
import type { TextFieldLike } from '../../../src/renderer/editor/runtime';

interface MockEditor {
  value: string;
  selectionStart: number;
  setSelectionRange: (start: number, end: number) => void;
  focus: () => void;
  inlineTextRunEnd?: () => number | null;
}

function setup(
  initialText = '',
  skills: AppSkill[] = [],
  insertSkillMention?: (
    entry: { kind: 'skill'; name: string },
    range: { start: number; end: number },
  ) => void,
  beforeExecute?: (cmd: string) => boolean,
) {
  const editor: MockEditor = {
    value: initialText,
    selectionStart: initialText.length,
    setSelectionRange(start: number) {
      this.selectionStart = start;
    },
    focus: () => {},
  };
  const text = ref(initialText);
  const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
  const emitted: string[] = [];
  const pushed: string[] = [];
  const slash = useSlashMenu({
    text,
    editorRef,
    skills: () => skills,
    emitCommand: (cmd) => emitted.push(cmd),
    historyPush: (entry) => pushed.push(entry),
    insertSkillMention,
    beforeExecute,
  });
  return { text, editor, emitted, pushed, slash };
}

describe('useSlashMenu — update', () => {
  it('stays closed for empty text', () => {
    const { slash } = setup('');
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it('opens and lists commands for a lone slash', () => {
    const { slash } = setup('/');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.length).toBeGreaterThan(0);
    expect(slash.active.value).toBe(0);
  });

  it('filters to matching commands', () => {
    const { slash } = setup('/com');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((i) => i.name)).toContain('/compact');
  });

  it('offers the session export command for an export prefix', () => {
    const { slash } = setup('/exp');
    slash.update();
    expect(slash.items.value.map((item) => item.name)).toContain('/export');
  });

  it('opens with an empty state when nothing matches', () => {
    const { slash } = setup('/zzzznotacommand');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value).toEqual([]);
  });

  it('closes once the token contains a space', () => {
    const { slash } = setup('/goal some task');
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it('closes for text that does not start with a slash', () => {
    const { slash } = setup('hello');
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it('includes session skills as /skill:<skill-name>', () => {
    const { slash } = setup('/', [{ name: 'deploy', description: 'deploy stuff', source: 'project' } as AppSkill]);
    slash.update();
    const names = slash.items.value.map((i) => i.name);
    expect(names).toContain('/skill:deploy');
  });

  it('keeps builtin-sourced skills unprefixed', () => {
    const { slash } = setup('/', [{ name: 'update-config', description: 'edit config', source: 'builtin' } as AppSkill]);
    slash.update();
    const names = slash.items.value.map((i) => i.name);
    expect(names).toContain('/update-config');
    expect(names).not.toContain('/skill:update-config');
  });

  it('matches a prefixed skill when filtering by its bare name', () => {
    const { slash } = setup('/depl', [{ name: 'deploy', description: 'deploy stuff', source: 'project' } as AppSkill]);
    slash.update();
    expect(slash.items.value.map((i) => i.name)).toContain('/skill:deploy');
  });

  it('opens for the Chinese enumeration comma an IME types for the slash key', () => {
    const { slash } = setup('、com');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((i) => i.name)).toContain('/compact');
  });

  it('stays closed for text that starts with 、 but matches no command', () => {
    const { slash } = setup('、zzzznotacommand');
    slash.update();
    expect(slash.open.value).toBe(false);
  });
});

it('preserves the draft when an immediate slash command is blocked', () => {
  const { slash, text, emitted, pushed } = setup('/new', [], undefined, (cmd) => cmd !== '/new');
  slash.update();
  slash.select(slash.items.value.find((item) => item.name === '/new')!);
  expect(text.value).toBe('/new');
  expect(pushed).toEqual([]);
  expect(emitted).toEqual([]);

  text.value = '/plan';
  slash.update();
  slash.select(slash.items.value.find((item) => item.name === '/plan')!);
  expect(emitted).toEqual(['/plan']);
});

describe('useSlashMenu — dismiss (Esc)', () => {
  function type(ctx: ReturnType<typeof setup>, value: string): void {
    ctx.text.value = value;
    ctx.slash.update();
  }

  it('stays closed while the dismissed token keeps being edited', () => {
    const ctx = setup('/co');
    ctx.slash.update();
    ctx.slash.dismiss();
    expect(ctx.slash.open.value).toBe(false);
    type(ctx, '/com');
    expect(ctx.slash.open.value).toBe(false);
  });

  it('reopens once the slash is deleted and typed again', () => {
    const ctx = setup('/co');
    ctx.slash.update();
    ctx.slash.dismiss();
    type(ctx, '');
    type(ctx, '/');
    expect(ctx.slash.open.value).toBe(true);
  });

  it('a plain close does not suppress the next keystroke', () => {
    const ctx = setup('/co');
    ctx.slash.update();
    ctx.slash.close();
    type(ctx, '/com');
    expect(ctx.slash.open.value).toBe(true);
  });
});

describe('useSlashMenu — complete (Tab)', () => {
  it('fills in the command name without running it and keeps the menu open', () => {
    const { text, emitted, pushed, slash } = setup('/ne');
    slash.update();
    slash.complete({ name: '/new', desc: '' });
    expect(text.value).toBe('/new');
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
    expect(slash.open.value).toBe(true);
    expect(slash.items.value[0]?.name).toBe('/new');
  });

  it('normalizes a 、 trigger to a slash', () => {
    const { text, slash } = setup('、ne');
    slash.update();
    slash.complete({ name: '/new', desc: '' });
    expect(text.value).toBe('/new');
  });

  it('inserts the skill pill for a name that cannot stay a single token', () => {
    const inserted: string[] = [];
    const { text, slash } = setup('/wri', [], (entry) => inserted.push(entry.name));
    slash.update();
    slash.complete({ name: '/skill:write goal', desc: '', isSkill: true, acceptsInput: true });
    expect(inserted).toEqual(['write goal']);
    expect(text.value).toBe('/wri');
  });

  it('keeps the completed variant active when two skills share a name', () => {
    const skills: AppSkill[] = [
      { name: 'review', description: 'First', path: '/a/review/SKILL.md', source: 'project' },
      { name: 'review', description: 'Second', path: '/b/review/SKILL.md', source: 'project' },
    ];
    const { text, slash } = setup('/rev', skills);
    slash.update();
    const second = slash.items.value.find((item) => item.skillPath === '/b/review/SKILL.md')!;
    slash.complete(second);
    expect(text.value).toBe('/skill:review');
    expect(slash.items.value[slash.active.value]?.skillPath).toBe('/b/review/SKILL.md');
    slash.update();
    expect(slash.items.value[slash.active.value]?.skillPath).toBe('/b/review/SKILL.md');
    text.value = '/skill:revie';
    slash.update();
    expect(slash.active.value).toBe(0);
  });
});

describe('useSlashMenu — select', () => {
  it('non-acceptsInput: clears text, pushes history, emits the command', () => {
    const { text, emitted, pushed, slash } = setup('/new');
    slash.select({ name: '/new', desc: '' });
    expect(text.value).toBe('');
    expect(pushed).toEqual(['/new']);
    expect(emitted).toEqual(['/new']);
    expect(slash.open.value).toBe(false);
  });

  it('replaces a 、 trigger with the selected command', () => {
    const { text, slash } = setup('、goal');
    slash.select({ name: '/goal', desc: '', acceptsInput: true });
    expect(text.value).toBe('/goal ');
  });

  it('acceptsInput: keeps the command in the box and does not emit yet', async () => {
    const { text, emitted, pushed, slash } = setup('/goal');
    slash.select({ name: '/goal', desc: '', acceptsInput: true });
    expect(text.value).toBe('/goal ');
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
    expect(slash.open.value).toBe(false);
    await nextTick();
  });

  it.each([
    ['/skill:deploy', 'deploy'],
    ['/update-config', 'update-config'],
    ['/skill:write goal', 'write goal'],
  ])('skill %s delegates to the mention-pill insertion path without source metadata', (command, name) => {
    const inserted: Array<{
      entry: { kind: 'skill'; name: string };
      range: { start: number; end: number };
    }> = [];
    const { text, emitted, pushed, slash } = setup('/ski', [], (entry, range) => {
      inserted.push({ entry, range });
    });

    slash.select({ name: command, desc: '', isSkill: true, acceptsInput: true });

    expect(inserted).toEqual([
      { entry: { kind: 'skill', name, path: '' }, range: { start: 0, end: 4 } },
    ]);
    expect(text.value).toBe('/ski');
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it('keeps the plain-text skill fallback when no pill insertion surface is available', async () => {
    const { text, emitted, pushed, slash } = setup('/dep');

    slash.select({ name: '/skill:deploy', desc: '', isSkill: true, acceptsInput: true });

    expect(text.value).toBe('/skill:deploy ');
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
    await nextTick();
  });
});

describe('useSlashMenu — inline skills', () => {
  const SKILLS: AppSkill[] = [
    { name: 'review', description: 'Review code changes', path: '/skills/review/SKILL.md', source: 'project' },
    { name: 'deploy', description: 'Deploy the release', path: '/skills/deploy/SKILL.md', source: 'plugin' },
    { name: 'update-config', description: 'Edit config', path: '/builtin/update-config/SKILL.md', source: 'builtin' },
    { name: 'var', description: 'Variable helper', path: '/skills/var/SKILL.md', source: 'project' },
    { name: 'write goal', description: 'Write a goal', path: '/skills/write-goal/SKILL.md', source: 'project' },
  ];

  function setupInline(
    initialText: string,
    options: { caret?: number; withReplaceText?: boolean; runEnd?: number; inlineSlashEnabled?: Ref<boolean> } = {},
  ) {
    const inserted: Array<{
      entry: { kind: 'skill'; name: string; path: string };
      range: { start: number; end: number };
    }> = [];
    const editor: MockEditor = {
      value: initialText,
      selectionStart: options.caret ?? initialText.length,
      setSelectionRange(start: number) {
        this.selectionStart = start;
      },
      focus: () => {},
      ...(options.runEnd !== undefined ? { inlineTextRunEnd: () => options.runEnd! } : {}),
    };
    const text = ref(initialText);
    const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
    const emitted: string[] = [];
    const pushed: string[] = [];
    const slash = useSlashMenu({
      text,
      editorRef,
      skills: () => SKILLS,
      inlineSlashEnabled: () => options.inlineSlashEnabled?.value !== false,
      emitCommand: (cmd) => emitted.push(cmd),
      historyPush: (entry) => pushed.push(entry),
      insertSkillMention: (entry, range) => inserted.push({ entry, range }),
      ...(options.withReplaceText === true
        ? {
            replaceText: (value: string, range: { start: number; end: number }) => {
              text.value = text.value.slice(0, range.start) + value + text.value.slice(range.end);
              editor.setSelectionRange(range.start + value.length, range.start + value.length);
              slash.update();
            },
          }
        : {}),
    });
    return { text, editor, emitted, pushed, inserted, slash };
  }

  it.each([
    ['space + /', '帮我 /'],
    ['newline + /', '帮我检查一下\n/'],
    ['tab + /', '帮我\t/'],
  ])('opens for %s and lists only skills, never builtin commands', (_label, draft) => {
    const { slash } = setupInline(draft);
    slash.update();
    expect(slash.open.value).toBe(true);
    const names = slash.items.value.map((item) => item.name);
    expect(names).toHaveLength(SKILLS.length);
    expect(names).toEqual(expect.arrayContaining(['/skill:review', '/skill:deploy', '/update-config', '/skill:var', '/skill:write goal']));
    expect(slash.items.value.every((item) => item.isSkill === true)).toBe(true);
    for (const builtin of ['/new', '/clear', '/login', '/plan', '/swarm', '/goal', '/btw', '/compact', '/undo', '/fork', '/reload', '/export', '/status']) {
      expect(names).not.toContain(builtin);
    }
  });

  it.each([
    ['space + 、', '帮我 、'],
    ['space + 、xxx', '帮我 、review'],
    ['newline + 、', '帮我检查一下\n、'],
    ['newline + 、xxx', '帮我检查一下\n、dep'],
    ['tab + 、', '帮我\t、'],
    ['tab + 、xxx', '帮我\t、var'],
    ['leading 、 before multiword draft', '、hello world', 1],
    ['leading 、 inside token before draft', '、hello world', 4],
  ])('treats inline 、 as plain punctuation for %s', (_label, draft, caret) => {
    const { text, emitted, pushed, slash } = setupInline(draft, { caret });
    slash.update();
    expect(slash.getToken()).toBeNull();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);

    slash.select({ name: '/clear', desc: '', noArgs: true });
    expect(text.value).toBe(draft);
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it('stays closed while continuing to type after an inline 、', () => {
    const { text, editor, slash } = setupInline('帮我 ');
    const type = (value: string): void => {
      text.value = value;
      editor.setSelectionRange(value.length, value.length);
      slash.update();
    };
    for (const next of ['帮我 、', '帮我 、r', '帮我 、re', '帮我 、review']) {
      type(next);
      expect(slash.getToken()).toBeNull();
      expect(slash.open.value).toBe(false);
    }
    type('帮我 、review /re');
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((item) => item.name)).toContain('/skill:review');
  });

  it('filters inline skills by prefix after / without surfacing builtin commands', () => {
    const { slash } = setupInline('帮我 /re');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((item) => item.name)).toContain('/skill:review');
    expect(slash.items.value.map((item) => item.name)).not.toContain('/reload');
  });

  it('does not offer builtin mode or panel commands for inline prefixes', () => {
    for (const prefix of ['/plan', '/goal', '/status', '/clear', '/compact', '/swarm']) {
      const { slash } = setupInline(`draft ${prefix}`);
      slash.update();
      expect(slash.items.value.some((item) => item.name === prefix)).toBe(false);
    }
  });

  it.each([
    ['a/b'],
    ['11/30'],
    ['src/foo'],
    ['http://example.com'],
    ['hello http://example.com/a'],
    ['hello/path'],
    ['hello/path、'],
  ])('stays closed for non-whitespace slash in %s', (draft) => {
    const { slash } = setupInline(draft);
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it('stays closed when the caret sits before the trigger character', () => {
    const { slash } = setupInline('/review', { caret: 0 });
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it.each([
    ['check /var/log please', 13],
    ['/var/log', 8],
    ['open /Users/example/repo', 23],
  ])('closes immediately when the token is a path %s', (draft, caret) => {
    const { slash } = setupInline(draft, { caret });
    slash.update();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);
  });

  it('closes an open inline menu as soon as a second slash is typed', () => {
    const { text, editor, slash } = setupInline('check /var');
    slash.update();
    expect(slash.open.value).toBe(true);
    text.value = 'check /var/log';
    editor.setSelectionRange(text.value.length, text.value.length);
    slash.update();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);
  });

  it('closes silently on zero inline matches instead of showing an empty menu', () => {
    const { slash } = setupInline('hello /zzzznotaskill');
    slash.update();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);
  });

  it('closes inline / when no skills are available', () => {
    const { slash } = setup('hello /', []);
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it('inserts the selected skill pill only over the inline token and preserves surrounding draft', () => {
    const draft = '帮我 /rev 这段代码';
    const caret = '帮我 /rev'.length;
    const { text, editor, emitted, pushed, inserted, slash } = setupInline(draft, { caret });
    slash.update();
    expect(slash.open.value).toBe(true);
    slash.select(slash.items.value.find((item) => item.skillPath === '/skills/review/SKILL.md')!);
    expect(inserted).toEqual([
      {
        entry: { kind: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
        range: { start: 3, end: caret },
      },
    ]);
    expect(text.value).toBe(draft);
    expect(editor.selectionStart).toBe(caret);
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
    expect(slash.open.value).toBe(false);
  });

  it('replaces an inline / token before a suffix with the selected skill pill', () => {
    const draft = '帮我 /dep 一下';
    const { inserted, slash } = setupInline(draft, { caret: '帮我 /dep'.length });
    slash.update();
    slash.select(slash.items.value[0]!);
    expect(inserted).toEqual([
      {
        entry: { kind: 'skill', name: 'deploy', path: '/skills/deploy/SKILL.md' },
        range: { start: 3, end: 7 },
      },
    ]);
  });

  it('inserts a multi-word inline skill pill directly on Tab completion', () => {
    const draft = 'please /wri now';
    const { inserted, slash } = setupInline(draft, { caret: 'please /wri'.length });
    slash.update();
    slash.complete({ name: '/skill:write goal', desc: '', isSkill: true, acceptsInput: true, skillPath: '/skills/write-goal/SKILL.md' });
    expect(inserted).toEqual([
      {
        entry: { kind: 'skill', name: 'write goal', path: '/skills/write-goal/SKILL.md' },
        range: { start: 7, end: 11 },
      },
    ]);
  });

  it('completes an inline skill token in place via replaceText without touching surrounding draft', async () => {
    const draft = '帮我 /rev 这段代码';
    const { text, editor, slash } = setupInline(draft, { caret: 7, withReplaceText: true });
    slash.update();
    slash.complete(slash.items.value[0]!);
    expect(text.value).toBe('帮我 /skill:review 这段代码');
    expect(editor.selectionStart).toBe('帮我 /skill:review'.length);
    expect(slash.open.value).toBe(true);
    expect(slash.items.value[slash.active.value]?.name).toBe('/skill:review');
    await nextTick();
  });

  it('completes an inline skill token in place without replaceText and preserves trailing text', async () => {
    const draft = '帮我 /dep 一下';
    const { text, editor, slash } = setupInline(draft, { caret: 7 });
    slash.update();
    slash.complete(slash.items.value[0]!);
    expect(text.value).toBe('帮我 /skill:deploy 一下');
    expect(slash.open.value).toBe(true);
    await nextTick();
    expect(editor.selectionStart).toBe('帮我 /skill:deploy'.length);
  });

  it('keeps the completed inline skill variant active when two skills share a name', () => {
    const skills: AppSkill[] = [
      { name: 'review', description: 'First', path: '/a/review/SKILL.md', source: 'project' },
      { name: 'review', description: 'Second', path: '/b/review/SKILL.md', source: 'project' },
    ];
    const editor: MockEditor = {
      value: 'check /rev',
      selectionStart: 10,
      setSelectionRange(start: number) { this.selectionStart = start; },
      focus: () => {},
    };
    const text = ref('check /rev');
    const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
    const slash = useSlashMenu({
      text,
      editorRef,
      skills: () => skills,
      emitCommand: () => {},
      historyPush: () => {},
    });
    slash.update();
    const second = slash.items.value.find((item) => item.skillPath === '/b/review/SKILL.md')!;
    slash.complete(second);
    expect(text.value).toBe('check /skill:review');
    expect(slash.items.value[slash.active.value]?.skillPath).toBe('/b/review/SKILL.md');
    slash.update();
    expect(slash.items.value[slash.active.value]?.skillPath).toBe('/b/review/SKILL.md');
    text.value = 'check /skill:revie';
    slash.update();
    expect(slash.active.value).toBe(0);
  });

  it('keeps a dismissed inline token closed while editing it and reopens for a new token', () => {
    const { text, editor, slash } = setupInline('hello /re');
    const type = (value: string): void => {
      text.value = value;
      editor.setSelectionRange(value.length, value.length);
      slash.update();
    };
    slash.update();
    slash.dismiss();
    expect(slash.open.value).toBe(false);
    type('hello /rev');
    expect(slash.open.value).toBe(false);
    type('hello /rev /');
    expect(slash.open.value).toBe(true);
  });

  it('reopens an inline token after its trigger is deleted and typed again', () => {
    const { text, editor, slash } = setupInline('hello /re');
    const type = (value: string): void => {
      text.value = value;
      editor.setSelectionRange(value.length, value.length);
      slash.update();
    };
    slash.update();
    slash.dismiss();
    type('hello ');
    type('hello /');
    expect(slash.open.value).toBe(true);
  });

  it('ignores programmatic builtin selection while an inline token is active', () => {
    const draft = 'draft /status';
    const { text, emitted, pushed, slash } = setupInline(draft);
    slash.update();
    slash.select({ name: '/status', desc: '', noArgs: true });
    expect(text.value).toBe(draft);
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it('falls back to inline plain-text skill completion when pill insertion is unavailable', async () => {
    const { text, slash } = setup('draft /dep', SKILLS);
    slash.update();
    slash.select({ name: '/skill:deploy', desc: '', isSkill: true, acceptsInput: true });
    expect(text.value).toBe('draft /skill:deploy ');
    await nextTick();
  });

  it('refreshes or closes the open menu when the caret moves without editing text', () => {
    const { editor, slash } = setupInline('ask /dep');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value[0]?.name).toBe('/skill:deploy');
    expect(slash.items.value.length).toBeLessThan(SKILLS.length);

    editor.setSelectionRange('ask /'.length, 'ask /'.length);
    slash.syncCaret();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value).toHaveLength(SKILLS.length);

    editor.setSelectionRange(0, 0);
    slash.syncCaret();
    expect(slash.open.value).toBe(false);
  });

  it.each([
    ['/hello world', 1],
    ['/draft text', 1],
    ['/draft text', 4],
    ['/goal some task', 5],
  ])('treats %s with caret at %d and draft text beyond the token as inline', (draft, caret) => {
    const { text, emitted, pushed, inserted, slash } = setupInline(draft, { caret });
    slash.update();
    expect(slash.getToken()?.inline).toBe(true);
    const names = slash.items.value.map((item) => item.name);
    expect(names).not.toContain('/new');
    expect(names).not.toContain('/clear');
    expect(names).not.toContain('/goal');
    expect(slash.items.value.every((item) => item.isSkill === true)).toBe(true);

    slash.select({ name: '/clear', desc: '', noArgs: true });
    expect(text.value).toBe(draft);
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it('inserts a leading skill pill over only the typed slash and preserves the following draft', () => {
    const draft = '/hello world';
    const { text, emitted, pushed, inserted, slash } = setupInline(draft, { caret: 1 });
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value).toHaveLength(SKILLS.length);
    slash.select(slash.items.value.find((item) => item.skillPath === '/skills/review/SKILL.md')!);
    expect(inserted).toEqual([
      {
        entry: { kind: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
        range: { start: 0, end: 1 },
      },
    ]);
    expect(text.value).toBe(draft);
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it('keeps pure leading command tokens in builtin command mode even when the caret moves inside the token', () => {
    const { slash } = setupInline('/new');
    slash.update();
    expect(slash.getToken()?.inline).toBe(false);
    expect(slash.items.value.map((item) => item.name)).toContain('/new');

    const mid = setupInline('/plan', { caret: 3 });
    mid.slash.update();
    expect(mid.slash.getToken()?.inline).toBe(false);
    expect(mid.slash.items.value.map((item) => item.name)).toContain('/plan');
  });

  it('treats a following atom bounded by inlineTextRunEnd as draft context and blocks builtins', () => {
    const draft = '/[app.ts](src/app.ts) ';
    const { text, emitted, pushed, inserted, slash } = setupInline(draft, { caret: 1, runEnd: 1 });
    slash.update();
    expect(slash.getToken()).toMatchObject({ start: 0, end: 1, wordEnd: 1, inline: true });
    expect(slash.open.value).toBe(true);
    const names = slash.items.value.map((item) => item.name);
    expect(names).not.toContain('/new');
    expect(names).not.toContain('/clear');
    expect(slash.items.value.every((item) => item.isSkill === true)).toBe(true);

    slash.select({ name: '/clear', desc: '', noArgs: true });
    expect(text.value).toBe(draft);
    expect(emitted).toEqual([]);
    expect(pushed).toEqual([]);
    expect(inserted).toEqual([]);

    slash.update();
    slash.select(slash.items.value.find((item) => item.skillPath === '/skills/review/SKILL.md')!);
    expect(inserted).toEqual([
      {
        entry: { kind: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
        range: { start: 0, end: 1 },
      },
    ]);
  });

  it.each([false, true])('completes through the slash word at an interior caret (withReplaceText=%s)', async (withReplaceText) => {
    const leading = setupInline('/new', { caret: 2, withReplaceText });
    leading.slash.update();
    leading.slash.complete({ name: '/new', desc: '', noArgs: true });
    expect(leading.text.value).toBe('/new');

    const partial = setupInline('/ne', { caret: 1, withReplaceText });
    partial.slash.update();
    partial.slash.complete({ name: '/new', desc: '', noArgs: true });
    expect(partial.text.value).toBe('/new');
    await nextTick();
    expect(partial.editor.selectionStart).toBe(4);

    const inline = setupInline('ask /dep', { caret: 5, withReplaceText });
    inline.slash.update();
    inline.slash.complete(inline.slash.items.value.find((item) => item.skillPath === '/skills/deploy/SKILL.md')!);
    expect(inline.text.value).toBe('ask /skill:deploy');
    await nextTick();
    expect(inline.editor.selectionStart).toBe('ask /skill:deploy'.length);
  });

  it.each([
    ['/foo/bar'],
    ['/Foo/B'],
    ['draft /foo/bar'],
    ['draft /Foo/B'],
  ])('keeps the menu open for the slash-bearing skill alias %s', (draft) => {
    const editor: MockEditor = {
      value: draft,
      selectionStart: draft.length,
      setSelectionRange(start: number) { this.selectionStart = start; },
      focus: () => {},
    };
    const text = ref(draft);
    const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
    const slash = useSlashMenu({
      text,
      editorRef,
      skills: () => [{ name: 'foo/bar', description: 'Nested skill', path: '/skills/foo-bar/SKILL.md', source: 'project' }],
      emitCommand: () => {},
      historyPush: () => {},
    });
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((item) => item.name)).toEqual(['/skill:foo/bar']);
  });

  it('still closes when a path extends beyond a slash-bearing skill name', () => {
    const editor: MockEditor = {
      value: 'draft /foo/bar/baz',
      selectionStart: 'draft /foo/bar/baz'.length,
      setSelectionRange(start: number) { this.selectionStart = start; },
      focus: () => {},
    };
    const text = ref(editor.value);
    const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
    const slash = useSlashMenu({
      text,
      editorRef,
      skills: () => [{ name: 'foo/bar', description: 'Nested skill', path: '/skills/foo-bar/SKILL.md', source: 'project' }],
      emitCommand: () => {},
      historyPush: () => {},
    });
    slash.update();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);
  });

  it.each([
    ['space + /', '帮我 /'],
    ['newline + /', '第一行\n/re'],
    ['tab + /', '帮我\t/'],
    ['leading / before draft', '/review hello', 1],
  ])('stays closed with empty items for %s when inline slash is disabled', (_label, draft, caret) => {
    const { slash } = setupInline(draft, { caret, inlineSlashEnabled: ref(false) });
    slash.update();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);
    expect(slash.ranges.value).toEqual([]);
  });

  it.each([
    ['/', '/new'],
    ['/rev', '/reload'],
    ['、', '/new'],
    ['、rev', '/reload'],
  ])('keeps leading %s opening builtin commands and skills when inline slash is disabled', (draft, expectedBuiltin) => {
    const { slash } = setupInline(draft, { inlineSlashEnabled: ref(false) });
    slash.update();
    expect(slash.open.value).toBe(true);
    const names = slash.items.value.map((item) => item.name);
    expect(names).toContain('/skill:review');
    expect(names).toContain(expectedBuiltin);
  });

  it('closes an open inline menu immediately when the setting turns off and keeps leading tokens working', async () => {
    const inlineSlashEnabled = ref(true);
    const { text, editor, slash } = setupInline('帮我 /rev', { inlineSlashEnabled });
    slash.update();
    expect(slash.open.value).toBe(true);

    inlineSlashEnabled.value = false;
    await nextTick();
    expect(slash.open.value).toBe(false);
    expect(slash.items.value).toEqual([]);
    expect(text.value).toBe('帮我 /rev');

    text.value = '/rev';
    editor.setSelectionRange(text.value.length, text.value.length);
    slash.update();
    expect(slash.open.value).toBe(true);
    const names = slash.items.value.map((item) => item.name);
    expect(names).toContain('/reload');
    expect(names).toContain('/skill:review');
  });

  it('keeps an explicitly primed inline token open when disabled without leaking to later typed tokens', () => {
    const inlineSlashEnabled = ref(false);
    const { text, editor, slash } = setupInline('已有草稿', { withReplaceText: true, inlineSlashEnabled });
    slash.primeInline();
    const start = text.value.length;
    const prefix = ' /';
    text.value = `${text.value}${prefix}`;
    editor.setSelectionRange(start + prefix.length, start + prefix.length);
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.every((item) => item.isSkill === true)).toBe(true);

    text.value = `${text.value}rev`;
    editor.setSelectionRange(text.value.length, text.value.length);
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value[0]?.name).toBe('/skill:review');
    expect(slash.items.value.every((item) => item.isSkill === true)).toBe(true);

    slash.close();
    text.value = `${text.value} /`;
    editor.setSelectionRange(text.value.length, text.value.length);
    slash.update();
    expect(slash.open.value).toBe(false);
  });

  it('preserves existing suffix words when Tab-completing a freshly inserted inline slash', () => {
    const { text, editor, slash } = setupInline('hello world', { caret: 6 });
    slash.update();
    text.value = 'hello /world';
    editor.setSelectionRange(7, 7);
    slash.update();
    expect(slash.open.value).toBe(true);

    slash.complete(slash.items.value.find((item) => item.name === '/update-config')!);
    expect(text.value).toBe('hello /update-configworld');
  });

  it('preserves existing suffix words when Tab-completing a fresh inline query typed before prose via replaceText', () => {
    const { text, editor, slash } = setupInline('hello world', { caret: 6, withReplaceText: true });
    slash.update();
    text.value = 'hello /updworld';
    editor.setSelectionRange(10, 10);
    slash.update();
    expect(slash.open.value).toBe(true);

    slash.complete(slash.items.value[0]!);
    expect(text.value).toBe('hello /update-configworld');
  });

  it('replaces the whole leading token when selecting a command or skill from an interior caret', () => {
    const { text, editor, slash } = setupInline('/compact');
    editor.setSelectionRange(4, 4);
    slash.update();
    expect(slash.open.value).toBe(true);

    slash.select(slash.items.value.find((item) => item.name === '/compact')!);
    expect(text.value).toBe('/compact ');

    const skillSetup = setupInline('/review');
    skillSetup.editor.setSelectionRange(3, 3);
    skillSetup.slash.update();
    skillSetup.slash.select(skillSetup.slash.items.value.find((item) => item.name === '/skill:review')!);
    expect(skillSetup.inserted).toEqual([
      { entry: { kind: 'skill', name: 'review', path: '/skills/review/SKILL.md' }, range: { start: 0, end: 7 } },
    ]);
  });
});

describe('useSlashMenu — skills refresh', () => {
  const LOADED: AppSkill[] = [
    { name: 'review', description: 'Review code', path: '/skills/review/SKILL.md', source: 'project' },
  ];

  function setupWithSkills(initialText: string, initialSkills: AppSkill[] = []) {
    const skills = ref<AppSkill[]>(initialSkills);
    const editor: MockEditor = {
      value: initialText,
      selectionStart: initialText.length,
      setSelectionRange(start: number) { this.selectionStart = start; },
      focus: () => {},
    };
    const text = ref(initialText);
    const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
    const slash = useSlashMenu({
      text,
      editorRef,
      skills: () => skills.value,
      emitCommand: () => {},
      historyPush: () => {},
    });
    return { text, editor, skills, slash };
  }

  it('refreshes candidates in an open menu when skills load', async () => {
    const { skills, slash } = setupWithSkills('/');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((item) => item.name)).not.toContain('/skill:review');

    skills.value = [...LOADED];
    await nextTick();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((item) => item.name)).toContain('/skill:review');
  });

  it('opens a focused inline zero-result token once skills finish loading', async () => {
    const { skills, slash } = setupWithSkills('hello /');
    slash.update();
    expect(slash.open.value).toBe(false);

    skills.value = [...LOADED];
    await nextTick();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.map((item) => item.name)).toEqual(['/skill:review']);
  });

  it('does not auto-open a restored token that has not been interacted with', async () => {
    const { skills, slash } = setupWithSkills('hello /');
    skills.value = [...LOADED];
    await nextTick();
    expect(slash.open.value).toBe(false);
  });

  it('does not reopen a closed menu when skills refresh', async () => {
    const { skills, slash } = setupWithSkills('hello /', LOADED);
    slash.update();
    expect(slash.open.value).toBe(true);

    slash.close();
    skills.value = [...LOADED, { name: 'release', description: 'Release', path: '/skills/release/SKILL.md', source: 'project' }];
    await nextTick();
    expect(slash.open.value).toBe(false);
  });

  it('does not reopen after blurring a zero-result token when skills arrive later', async () => {
    const { text, editor, skills, slash } = setupWithSkills('hello /');
    slash.update();
    expect(slash.open.value).toBe(false);

    slash.close();
    skills.value = [...LOADED];
    await nextTick();
    expect(slash.open.value).toBe(false);

    text.value = 'hello /r';
    editor.setSelectionRange(text.value.length, text.value.length);
    slash.update();
    expect(slash.open.value).toBe(true);
  });

  it('does not reopen a dismissed menu when skills refresh', async () => {
    const { skills, slash } = setupWithSkills('/');
    slash.update();
    slash.dismiss();
    expect(slash.open.value).toBe(false);

    skills.value = [...LOADED];
    await nextTick();
    expect(slash.open.value).toBe(false);
  });
});

describe('useSlashMenu — skill order', () => {
  const SERVER_ORDER: AppSkill[] = [
    { name: 'agent-browser', description: 'Browse', path: '/home/.kimi-code/skills/agent-browser/SKILL.md', source: 'user' },
    { name: 'check-docs', description: 'Docs', path: 'builtin://check-docs', source: 'builtin' },
    { name: 'deploy', description: 'Deploy', path: '/plugins/ship/skills/deploy/SKILL.md', source: 'plugin' },
    { name: 'gen-changesets', description: 'Changesets', path: '/work/main/.agents/skills/gen-changesets/SKILL.md', source: 'project', workspaceDir: '/work/main' },
    { name: 'lint', description: 'Lint', path: '/work/alpha/.agents/skills/lint/SKILL.md', source: 'project', workspaceDir: '/work/alpha' },
    { name: 'review', description: 'Review', path: '/work/zeta/.agents/skills/review/SKILL.md', source: 'project', workspaceDir: '/work/zeta' },
    { name: 'review', description: 'Review', path: '/work/alpha/.agents/skills/review/SKILL.md', source: 'project', workspaceDir: '/work/alpha' },
    { name: 'write-goal', description: 'Goal', path: 'builtin://write-goal', source: 'builtin' },
    { name: 'brainstorm', description: 'Brainstorm', path: '/home/.kimi-code/skills/brainstorm/SKILL.md', source: 'user' },
  ];

  const EMPTY_QUERY_ORDER = [
    '/work/main/.agents/skills/gen-changesets/SKILL.md',
    '/work/alpha/.agents/skills/lint/SKILL.md',
    '/work/alpha/.agents/skills/review/SKILL.md',
    '/work/zeta/.agents/skills/review/SKILL.md',
    '/home/.kimi-code/skills/agent-browser/SKILL.md',
    '/home/.kimi-code/skills/brainstorm/SKILL.md',
    '/plugins/ship/skills/deploy/SKILL.md',
    'builtin://check-docs',
    'builtin://write-goal',
  ];

  function setupOrdered(initialText: string) {
    const editor: MockEditor = {
      value: initialText,
      selectionStart: initialText.length,
      setSelectionRange(start: number) { this.selectionStart = start; },
      focus: () => {},
    };
    const text = ref(initialText);
    const editorRef = ref(editor as unknown as TextFieldLike) as Ref<TextFieldLike | null>;
    const slash = useSlashMenu({
      text,
      editorRef,
      skills: () => SERVER_ORDER,
      currentDir: () => '/work/main/packages/app',
      emitCommand: () => {},
      historyPush: () => {},
    });
    return { slash };
  }

  it('lists inline skills by source group, main project folder first, then alphabetically', () => {
    const { slash } = setupOrdered('help me /');
    slash.update();
    expect(slash.open.value).toBe(true);
    expect(slash.items.value.every((item) => item.isSkill === true)).toBe(true);
    expect(slash.items.value.map((item) => item.skillPath)).toEqual(EMPTY_QUERY_ORDER);
  });

  it('keeps commands first and orders the skill section the same way for a leading slash', () => {
    const { slash } = setupOrdered('/');
    slash.update();
    const firstSkill = slash.items.value.findIndex((item) => item.isSkill === true);
    expect(firstSkill).toBeGreaterThan(0);
    expect(slash.items.value.slice(0, firstSkill).every((item) => item.isSkill !== true)).toBe(true);
    expect(slash.items.value.slice(firstSkill).map((item) => item.skillPath)).toEqual(EMPTY_QUERY_ORDER);
  });

  it('keeps relevance order with the server default variant first once a query is typed', () => {
    const { slash } = setupOrdered('/skill:review');
    slash.update();
    expect(slash.items.value.map((item) => item.skillPath)).toEqual([
      '/work/zeta/.agents/skills/review/SKILL.md',
      '/work/alpha/.agents/skills/review/SKILL.md',
    ]);
  });
});
