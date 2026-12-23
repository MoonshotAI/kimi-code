// @vitest-environment jsdom
import { createApp, h, nextTick, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSkill } from '../../../src/renderer/core/api';

const clientState = vi.hoisted(() => ({
  activeSessionId: null as null | Ref<string | null>,
  skills: null as null | Ref<AppSkill[]>,
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useSessionMentionSearch: () => ({ sessionMentionCandidates: vue.ref([]), searchSessionMentions: vi.fn(async () => []) }),
    useConversationStatus: () => ({ status: vue.ref({}) }),
    useModelProvider: () => ({ models: vue.ref([]), recentModelIds: vue.ref([]) }),
    useActiveSkills: () => ({ skills: clientState.skills!, skillsLoaded: vue.ref(true) }),
    useModelSwitching: () => ({ setThinking: vi.fn(), selectModel: vi.fn() }),
    useQueuedPrompts: () => ({ queued: vue.ref([]) }),
    usePromptPipeline: () => ({
      uploadImage: vi.fn(async () => ({ fileId: 'fake-upload', name: 'mock.png', mediaType: 'image/png' })),
    }),
    useChatGate: () => ({ chatGateVerdict: vue.ref(null) }),
    usePromptPrediction: () => ({
      promptPrediction: vue.ref(null),
      acceptPromptPrediction: vi.fn(() => null),
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
    }),
    useActiveSession: () => ({ activeSessionEnvironment: vue.ref('local') }),
    useSessionActivity: () => ({
      activity: vue.ref('idle'),
      working: vue.ref(false),
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
    }),
    useConversationViews: () => ({ goal: vue.ref(null), activationBadges: vue.ref([]) }),
  };
});
vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({}) }),
    warningsStore: () => vue.reactive({ pushWarning: vi.fn() }),
    modeStore: () => vue.reactive({
      thinking: vue.ref('high'),
      planMode: vue.ref(false),
      planArmed: vue.ref(false),
      swarmMode: vue.ref(false),
      towerMode: vue.ref(false),
      goalMode: vue.ref(false),
      toggleGoalMode: vi.fn(),
      togglePlanMode: vi.fn(),
      toggleSwarmMode: vi.fn(),
      toggleTowerMode: vi.fn(),
    }),
    permissionsStore: () => vue.reactive({ setPermission: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>('sess-inline');
  clientState.skills = vue.ref<AppSkill[]>([]);
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: clientState.activeSessionId!,
    }),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../../src/renderer/client/testing';
import { useInlineSlashTrigger } from '../../../src/renderer/client/composables';
import { liveComposerEditorFor, runComposerMenuEdit, type ComposerEditorApi } from '../../../src/renderer/editor/runtime';
import Composer from '../../../src/renderer/features/composer/Composer.vue';

const SKILLS: AppSkill[] = [
  { name: 'review', description: 'Review code changes', path: '/skills/review/SKILL.md', source: 'project' },
  { name: 'release-notes', description: 'Draft release notes', path: '/skills/release-notes/SKILL.md', source: 'user' },
];

let app: App | undefined;
let host: HTMLDivElement;
let mobileViewport = false;
let submitted: string[] = [];
let sessionSeq = 0;
let currentSid = '';

const originalUserAgent = window.navigator.userAgent;
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function mountComposer(): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: mobileViewport ? IPHONE_UA : originalUserAgent,
  });
  submitted = [];
  app = createApp({
    render: () => h(Composer, {
      onSubmit: (payload: { text: string }) => { submitted.push(payload.text); },
    }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
}

function editorApi(): ComposerEditorApi {
  const api = liveComposerEditorFor(currentSid);
  if (!api) throw new Error('composer editor is not registered');
  return api;
}

function inputEl(): HTMLElement {
  return host.querySelector<HTMLElement>('[aria-label="消息输入框"]')!;
}

function slashMenuEl(): HTMLElement | null {
  return host.querySelector<HTMLElement>('#composer-slash-menu');
}

function optionNames(): string[] {
  return [...document.querySelectorAll('#composer-slash-menu [role="option"] .slash-name')].map((el) => el.textContent ?? '');
}

function pressKey(key: string): void {
  inputEl().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  showOnlyWorkspace('ws-1');
  mobileViewport = false;
  const createStorage = (): Storage => {
    const storage = new Map<string, string>();
    return {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
      clear: () => storage.clear(),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() { return storage.size; },
    };
  };
  vi.stubGlobal('localStorage', createStorage());
  vi.stubGlobal('sessionStorage', createStorage());
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 20)],
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(0, 0, 10, 20),
  });
  window.scrollBy = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: mobileViewport && query.includes('max-width'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  currentSid = `sess-inline-${++sessionSeq}`;
  clientState.activeSessionId!.value = currentSid;
  clientState.skills!.value = [...SKILLS];
  initClientApi(createFakeKimiWebApi());
  useInlineSlashTrigger().setInlineSlashTrigger(true);
  host = document.createElement('div');
  document.body.append(host);
  mountComposer();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  document.querySelectorAll('body > .sheet-root').forEach((el) => el.remove());
  useInlineSlashTrigger().setInlineSlashTrigger(true);
  resetClientApi();
});

describe('Composer inline slash menu', () => {
  it('opens a skills-only menu after a Chinese draft and / and inserts the pill mid-draft', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '帮我检查一下');
    ed.insertTextAt(ed.getText().length, ' /');
    await nextTick();

    const menu = slashMenuEl();
    expect(menu).not.toBeNull();
    const names = optionNames();
    expect(names).toEqual(['review', 'release-notes']);
    expect(host.querySelector('.slash-section-label')?.textContent).toBe('技能');
    expect(names).not.toContain('clear');
    expect(names).not.toContain('plan');
    expect(names).not.toContain('status');

    ed.insertTextAt(ed.getText().length, ' 这段代码');
    await nextTick();
    expect(slashMenuEl()).toBeNull();

    ed.setSelectionRange('帮我检查一下 /'.length, '帮我检查一下 /'.length);
    ed.insertTextAt('帮我检查一下 /'.length, 'rev');
    await nextTick();
    expect(optionNames()[0]).toBe('review');

    pressKey('Enter');
    await nextTick();

    expect(slashMenuEl()).toBeNull();
    const skillPill = inputEl().querySelector('.mention-pill.mention-skill');
    expect(skillPill?.getAttribute('data-mention-name')).toBe('review');
    expect(inputEl().textContent).toBe('帮我检查一下 review 这段代码');
    expect(ed.getSkillMentions()).toEqual([{ name: 'review', path: '/skills/review/SKILL.md' }]);
    expect(ed.getText()).toContain('这段代码');
    expect(ed.getText()).toContain('帮我检查一下 ');
  });

  it('keeps inline 、 as plain punctuation after spaces and newlines and lets Enter submit', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '帮我检查一下');
    ed.insertTextAt(ed.getText().length, ' 、');
    await nextTick();
    expect(slashMenuEl()).toBeNull();

    ed.insertTextAt(ed.getText().length, 'review');
    await nextTick();
    expect(slashMenuEl()).toBeNull();

    ed.insertTextAt(ed.getText().length, '\n、dep');
    await nextTick();
    expect(slashMenuEl()).toBeNull();

    pressKey('Enter');
    await nextTick();
    expect(submitted).toEqual(['帮我检查一下 、review\n、dep']);
    expect(ed.getSkillMentions()).toEqual([]);
  });

  it('keeps existing mention pills intact when completing an inline skill with Tab', async () => {
    const ed = editorApi();
    ed.insertMention({ kind: 'file', name: 'app.ts', path: 'src/app.ts' }, { start: 0, end: 0 });
    ed.insertTextAt(ed.getText().length, '看看 /rel');
    await nextTick();

    expect(optionNames()[0]).toBe('release-notes');
    pressKey('Tab');
    await nextTick();

    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');
    expect(ed.getText()).toContain('/skill:release-notes');

    pressKey('Enter');
    await nextTick();

    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');
    expect(inputEl().querySelector('.mention-pill.mention-skill')?.getAttribute('data-mention-name')).toBe('release-notes');
    expect(ed.getSkillMentions()).toEqual([{ name: 'release-notes', path: '/skills/release-notes/SKILL.md' }]);
  });

  it('opens skills after a newline and keeps /var/log and prose slashes silent', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '第一行\n/');
    await nextTick();
    expect(optionNames()).toEqual(['review', 'release-notes']);

    pressKey('Escape');
    await nextTick();
    expect(host.querySelector('.slash-menu')).toBeNull();

    ed.replaceTextRange({ start: 0, end: ed.getText().length }, '请看 /var/log 和 11/30 以及 a/b');
    await nextTick();
    expect(host.querySelector('.slash-menu')).toBeNull();
  });

  it('closes an inline zero-match menu so Enter submits the draft instead of being swallowed', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '帮我 /notaskill');
    await nextTick();
    expect(host.querySelector('.slash-menu')).toBeNull();

    pressKey('Enter');
    await nextTick();
    expect(submitted).toEqual(['帮我 /notaskill']);
  });

  it.each(['/', '、'])('keeps leading %s listing builtin commands alongside skills', async (trigger) => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, trigger);
    await nextTick();
    const names = optionNames();
    expect(names).toContain('new');
    expect(names).toContain('plan');
    expect(names).toContain('compact');
    expect(names).toContain('review');
    expect(names).toContain('release-notes');
  });

  it('treats / typed before an existing one-word mention pill as inline and preserves the pill', async () => {
    const ed = editorApi();
    ed.insertMention({ kind: 'file', name: 'app.ts', path: 'src/app.ts' }, { start: 0, end: 0 });
    ed.setSelectionRange(0, 0);
    ed.insertTextAt(0, '/');
    await nextTick();

    const names = optionNames();
    expect(names).toEqual(['review', 'release-notes']);
    expect(names).not.toContain('new');
    expect(names).not.toContain('clear');

    pressKey('Enter');
    await nextTick();

    expect(inputEl().querySelector('.mention-pill.mention-skill')?.getAttribute('data-mention-name')).toBe('review');
    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');
    expect(ed.getText()).toContain('[app.ts](src/app.ts)');
    expect(submitted).toEqual([]);
  });

  it('completes through the slash word when Tab is pressed at an interior caret', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '/new');
    ed.setSelectionRange(2, 2);
    document.dispatchEvent(new Event('selectionchange'));
    await nextTick();
    expect(optionNames()).toContain('new');

    pressKey('Tab');
    await nextTick();
    expect(ed.getText()).toBe('/new');

    ed.replaceTextRange({ start: 0, end: ed.getText().length }, 'ask /rev');
    ed.setSelectionRange('ask /re'.length, 'ask /re'.length);
    document.dispatchEvent(new Event('selectionchange'));
    await nextTick();
    expect(optionNames()[0]).toBe('review');

    pressKey('Tab');
    await nextTick();
    expect(ed.getText()).toBe('ask /skill:review');
  });

  it('preserves the draft when priming / from the mobile Add menu', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '已有草稿');
    await nextTick();

    host.querySelector<HTMLButtonElement>('.composer-attach')?.click();
    await nextTick();
    const slashEntry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('命令'));
    expect(slashEntry).toBeDefined();
    slashEntry!.click();
    await nextTick();
    await nextTick();

    expect(ed.getText()).toBe('已有草稿 /');
    expect(optionNames()).toEqual(['review', 'release-notes']);
  });

  it('preserves suffix text, existing pills, and undo history when filtering inline slash in the mobile sheet', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    const ed = editorApi();
    ed.insertMention({ kind: 'file', name: 'app.ts', path: 'src/app.ts' }, { start: 0, end: 0 });
    ed.insertTextAt(ed.getText().length, 'hello /view');
    await nextTick();
    expect(optionNames()).toEqual(['review']);

    const caret = ed.getText().length - 'view'.length;
    ed.setSelectionRange(caret, caret);
    const sheetInput = document.querySelector<HTMLInputElement>('.sheet-root input');
    expect(sheetInput).not.toBeNull();
    sheetInput!.value = 're';
    sheetInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    expect(ed.getText()).toContain('hello /review');
    expect(optionNames()[0]).toBe('review');
    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');

    expect(runComposerMenuEdit(inputEl(), 'undo')).toBe(true);
    await nextTick();
    expect(ed.getText()).toContain('hello /view');
    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');
  });

  it('treats / typed before an existing draft as inline and preserves the draft after selecting a skill', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, 'hello world');
    ed.setSelectionRange(0, 0);
    ed.insertTextAt(0, '/');
    await nextTick();

    expect(optionNames()).toEqual(['review', 'release-notes']);
    pressKey('Enter');
    await nextTick();

    expect(inputEl().querySelector('.mention-pill.mention-skill')?.getAttribute('data-mention-name')).toBe('review');
    expect(inputEl().textContent).toBe('review hello world');
    expect(ed.getText()).toContain('hello world');
    expect(submitted).toEqual([]);
  });

  it('preserves suffix text, existing pills, and undo history when filtering an added mention in the mobile sheet', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    const ed = editorApi();
    ed.insertMention({ kind: 'file', name: 'app.ts', path: 'src/app.ts' }, { start: 0, end: 0 });
    ed.insertTextAt(ed.getText().length, 'hello world');
    await nextTick();

    const caret = ed.getText().indexOf('world');
    ed.setSelectionRange(caret, caret);
    host.querySelector<HTMLButtonElement>('.composer-attach')?.click();
    await nextTick();
    const mentionEntry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('提及'));
    expect(mentionEntry).toBeDefined();
    mentionEntry!.click();
    await nextTick();
    await nextTick();

    expect(ed.getText()).toContain('hello @world');
    const sheetInput = document.querySelector<HTMLInputElement>('.sheet-root input');
    expect(sheetInput).not.toBeNull();
    sheetInput!.value = 're';
    sheetInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    expect(ed.getText()).toContain('hello @reworld');
    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');

    expect(runComposerMenuEdit(inputEl(), 'undo')).toBe(true);
    await nextTick();
    expect(ed.getText()).toContain('hello @world');
    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');

    sheetInput!.value = 're';
    sheetInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    sheetInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await nextTick();

    expect(inputEl().querySelector('.mention-pill.mention-skill')?.getAttribute('data-mention-name')).toBe('review');
    expect(inputEl().textContent).toContain('hello review world');
    expect(inputEl().querySelector('.mention-pill.mention-file')?.getAttribute('data-mention-name')).toBe('app.ts');
  });

  it('does not reopen the closed mobile slash sheet when skills refresh', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '已有草稿');
    await nextTick();

    host.querySelector<HTMLButtonElement>('.composer-attach')?.click();
    await nextTick();
    const slashEntry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('命令'));
    slashEntry!.click();
    await nextTick();
    await nextTick();
    expect(document.querySelector('.sheet-root')).not.toBeNull();

    document.querySelector<HTMLElement>('.sheet-scrim')?.click();
    await nextTick();
    await nextTick();
    expect(inputEl().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.sheet-root:not(.sheet-leave-active)')).toBeNull();

    clientState.skills!.value = [
      ...SKILLS,
      { name: 'deploy', description: 'Deploy', path: '/skills/deploy/SKILL.md', source: 'plugin' },
    ];
    await nextTick();
    await nextTick();
    expect(inputEl().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.sheet-root:not(.sheet-leave-active)')).toBeNull();
    expect(ed.getText()).toBe('已有草稿 /');
  });

  it('does not open the mobile slash sheet when skills arrive after a pending inline / blurs', async () => {
    app?.unmount();
    mobileViewport = true;
    clientState.skills!.value = [];
    mountComposer();
    await nextTick();

    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '已有草稿 /');
    await nextTick();
    expect(slashMenuEl()).toBeNull();
    expect(document.querySelector('.sheet-root')).toBeNull();

    inputEl().dispatchEvent(new FocusEvent('blur'));
    await nextTick();

    clientState.skills!.value = [...SKILLS];
    await nextTick();
    await nextTick();
    expect(inputEl().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.sheet-root:not(.sheet-leave-active)')).toBeNull();
    expect(ed.getText()).toBe('已有草稿 /');
  });

  it('keeps inline / silent when the setting is off, submits with Enter, and preserves leading / and 、', async () => {
    useInlineSlashTrigger().setInlineSlashTrigger(false);
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '帮我检查 /rev\n/');
    await nextTick();

    expect(slashMenuEl()).toBeNull();
    expect(inputEl().getAttribute('aria-expanded')).toBe('false');

    pressKey('Enter');
    await nextTick();
    expect(submitted).toEqual(['帮我检查 /rev\n/']);

    ed.replaceTextRange({ start: 0, end: ed.getText().length }, '/');
    await nextTick();
    expect(optionNames()).toContain('new');
    expect(optionNames()).toContain('review');

    ed.replaceTextRange({ start: 0, end: ed.getText().length }, '、');
    await nextTick();
    expect(optionNames()).toContain('new');
    expect(optionNames()).toContain('review');
  });

  it('closes an open inline menu immediately when the setting turns off so Enter sends the draft', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '帮我检查 /rev');
    await nextTick();
    expect(slashMenuEl()).not.toBeNull();

    useInlineSlashTrigger().setInlineSlashTrigger(false);
    await nextTick();
    expect(slashMenuEl()).toBeNull();
    expect(inputEl().getAttribute('aria-expanded')).toBe('false');

    pressKey('Enter');
    await nextTick();
    expect(submitted).toEqual(['帮我检查 /rev']);
  });

  it('keeps the explicit mobile Add menu slash entry working when the inline setting is off', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();
    useInlineSlashTrigger().setInlineSlashTrigger(false);

    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '已有草稿');
    await nextTick();

    host.querySelector<HTMLButtonElement>('.composer-attach')?.click();
    await nextTick();
    const slashEntry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('命令'));
    expect(slashEntry).toBeDefined();
    slashEntry!.click();
    await nextTick();
    await nextTick();

    expect(ed.getText()).toBe('已有草稿 /');
    expect(optionNames()).toEqual(['review', 'release-notes']);

    const sheetInput = document.querySelector<HTMLInputElement>('.sheet-root input');
    expect(sheetInput).not.toBeNull();
    sheetInput!.value = 're';
    sheetInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(optionNames()[0]).toBe('review');

    sheetInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
    expect(inputEl().querySelector('.mention-pill.mention-skill')?.getAttribute('data-mention-name')).toBe('review');

    ed.insertTextAt(ed.getText().length, ' /');
    await nextTick();
    expect(document.querySelector('.sheet-root:not(.sheet-leave-active)')).toBeNull();
    expect(inputEl().getAttribute('aria-expanded')).toBe('false');
  });

  it('preserves the following draft word when Tab-completing / inserted directly before an existing word', async () => {
    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, '帮我检查 world');
    const offset = '帮我检查 '.length;
    ed.setSelectionRange(offset, offset);
    ed.insertTextAt(offset, '/');
    await nextTick();
    expect(optionNames()).toContain('release-notes');

    pressKey('Tab');
    await nextTick();
    expect(ed.getText()).toContain('world');
    expect(ed.getText()).toContain('/skill:review');
  });

  it.each([
    { trigger: '/', query: 'r', expected: '已有草稿 /r' },
    { trigger: '@', query: 'r', expected: '已有草稿 @r' },
  ])('keeps focus in the mobile $trigger sheet search input during IME composition updates', async ({ trigger, query, expected }) => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    const ed = editorApi();
    ed.replaceTextRange({ start: 0, end: 0 }, `已有草稿 ${trigger}`);
    await nextTick();

    const sheetInput = document.querySelector<HTMLInputElement>('.sheet-root input');
    expect(sheetInput).not.toBeNull();
    sheetInput!.focus();
    let sheetBlurs = 0;
    let editorFocuses = 0;
    sheetInput!.addEventListener('blur', () => { sheetBlurs++; });
    inputEl().addEventListener('focus', () => { editorFocuses++; });

    sheetInput!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    sheetInput!.value = query;
    sheetInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    expect(sheetBlurs).toBe(0);
    expect(editorFocuses).toBe(0);
    expect(document.activeElement).toBe(sheetInput);
    expect(ed.getText()).toBe(expected);
    sheetInput!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
});

describe('mobile Add menu slash and mention sheets', () => {
  it.each(['命令', '提及'])('does not auto-focus the search input when opened from %s in the Add menu', async (label) => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    host.querySelector<HTMLButtonElement>('.composer-attach')?.click();
    await nextTick();
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes(label));
    expect(entry).toBeDefined();
    entry!.click();
    await nextTick();
    await nextTick();
    for (let i = 0; i < 6; i++) await nextTick();
    await nextTick();

    const sheetInput = document.querySelector<HTMLInputElement>('.sheet-root input');
    expect(sheetInput).not.toBeNull();
    expect(document.activeElement).not.toBe(sheetInput);
    expect(inputEl().contains(document.activeElement)).toBe(false);
  });

  it('does not restore focus to the editor when opening the file picker from the Add menu', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    inputEl().focus();
    await nextTick();
    expect(inputEl().contains(document.activeElement)).toBe(true);

    const inputClickSpy = vi.spyOn(HTMLInputElement.prototype, 'click');
    host.querySelector<HTMLButtonElement>('.composer-attach')?.click();
    await nextTick();

    const fileEntry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.querySelector('.am-name')?.textContent?.trim() === '文件',
    );
    expect(fileEntry).toBeDefined();
    fileEntry!.click();
    await nextTick();
    for (let i = 0; i < 6; i++) await nextTick();
    await nextTick();

    expect(inputClickSpy).toHaveBeenCalled();
    expect(inputEl().contains(document.activeElement)).toBe(false);
    inputClickSpy.mockRestore();
  });

  it('does not focus the editor when picked images are inserted after choosing files', async () => {
    app?.unmount();
    mobileViewport = true;
    mountComposer();
    await nextTick();

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    const file = new File(['image-bytes'], 'sample.png', { type: 'image/png' });
    Object.defineProperty(fileInput!, 'files', { configurable: true, value: [file] });
    fileInput!.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    await nextTick();

    expect(inputEl().contains(document.activeElement)).toBe(false);
  });
});
