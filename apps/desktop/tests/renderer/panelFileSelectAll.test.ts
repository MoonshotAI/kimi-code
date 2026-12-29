// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, type VNode } from 'vue';

vi.mock('../../src/renderer/markdown', () => import('./features/helpers/plainMarkdown'));

import { useSidebarTabs } from '../../src/renderer/core/composables';
import { AgentPanel, ChangesPanel, FilePreview } from '../../src/renderer/features';
import type { KimiWebApi } from '../../src/renderer/core/api';
import type { FileData } from '../../src/renderer/core/client/types';
import filePreviewSource from '../../src/renderer/features/FilePreview.vue?raw';
import sideChatPanelSource from '../../src/renderer/features/chat/SideChatPanel.vue?raw';
import agentDetailPanelSource from '../../src/renderer/features/chat/AgentDetailPanel.vue?raw';
import compactionPanelSource from '../../src/renderer/features/chat/CompactionPanel.vue?raw';
import turnDiffPanelSource from '../../src/renderer/features/chat/TurnDiffPanel.vue?raw';
import changesPanelSource from '../../src/renderer/features/changes/ChangesPanel.vue?raw';
import chatPaneSource from '../../src/renderer/features/chat/ChatPane.vue?raw';
import turnFailedCardSource from '../../src/renderer/features/chat/TurnFailedCard.vue?raw';
import workingIndicatorSource from '../../src/renderer/features/chat/WorkingIndicator.vue?raw';
import { exchange, openConversation, restoreLayout, stubBrowser, type ConversationRig } from './features/helpers/conversationRig';
import { cleanup, render, screen, settle } from './features/helpers/dom';

const appMenuSource = readFileSync(resolve(__dirname, '../../src/renderer/composables/useAppMenu.ts'), 'utf8');

let apple = false;

function setApplePlatform(value: boolean): void {
  apple = value;
  Object.defineProperty(window.navigator, 'platform', {
    value: value ? 'MacIntel' : 'Linux x86_64',
    configurable: true,
  });
}

const FILE_LINES = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;'];
const CHAT_ANSWER = 'CHAT_TRANSCRIPT_SENTINEL';

function codeFile(): FileData {
  return {
    path: '/workspace/src/example.ts',
    content: `${FILE_LINES.join('\n')}\n`,
    encoding: 'utf-8',
    mime: 'text/plain',
    languageId: 'typescript',
    isBinary: false,
    size: 80,
  };
}

function exampleFilePreview(): VNode {
  return h(FilePreview, {
    file: codeFile(),
    loading: false,
    displayPath: '/workspace/src/example.ts',
    treeAvailable: true,
    treeOpen: true,
  }, {
    sidebar: () => h('div', { class: 'tree-list' }, 'FILE_TREE_SENTINEL'),
  });
}

let rig: ConversationRig;
let panel: HTMLElement;

async function openWorkspace(renderPanel: (sessionId: string) => VNode = exampleFilePreview, api: Partial<KimiWebApi> = {}): Promise<void> {
  rig = await openConversation({ turns: [exchange(0, 'What does the transcript hold?', CHAT_ANSWER)], api });
  const sessionId = rig.sessionId;
  const shell = defineComponent({
    render: () => h('aside', { class: 'global-preview open' }, [
      h('div', { class: 'panel-tab-bar' }, [
        h('button', { class: 'ptb-tab-main', type: 'button' }, 'PANEL_TAB_SENTINEL'),
      ]),
      h('div', { class: 'pt-body' }, [renderPanel(sessionId)]),
    ]),
  });
  panel = render(shell).host;
  await settle();
  await nextTick();
}

function changedFiles(files: Array<{ path: string; indexStatus: string; worktreeStatus: string }>): Partial<KimiWebApi> {
  return {
    getGitStatus: async () => ({
      branch: 'header-branch-sentinel',
      ahead: 0,
      behind: 0,
      entries: {},
      additions: 0,
      deletions: 0,
      pullRequest: null,
      files,
    }),
    getFileDiff: async (_sid: string, path: string) => ({ path, diff: '', truncated: false }),
    readFile: async () => ({ size: 1 }),
  } as unknown as Partial<KimiWebApi>;
}

function changesPanel(sessionId: string): VNode {
  return h(ChangesPanel, { sessionId, cwd: '/workspace' });
}

function pointerDown(target: Element): void {
  target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
}

function pressSelectAll(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'a',
    code: 'KeyA',
    metaKey: apple,
    ctrlKey: !apple,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function selectedText(): string {
  return window.getSelection()?.toString() ?? '';
}

beforeAll(() => {
  useSidebarTabs().setSidebarTabs(true);
});

beforeEach(() => {
  stubBrowser();
  setApplePlatform(false);
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  cleanup();
  vi.unstubAllGlobals();
  restoreLayout();
});

describe.each([
  ['Ctrl+A on Windows/Linux', false],
  ['Cmd+A on macOS', true],
])('right panel file preview select-all (%s)', (_label, isApple) => {
  beforeEach(async () => {
    setApplePlatform(isApple);
    await openWorkspace();
  });

  it('selects only the file content after clicking inside the file preview', async () => {
    pointerDown(panel.querySelector('.fp-body .hl-text')!);

    const event = pressSelectAll(document.body);
    await nextTick();

    expect(event.defaultPrevented).toBe(true);
    const selection = window.getSelection()!;
    expect(selection.isCollapsed).toBe(false);
    for (const line of FILE_LINES) expect(selection.toString()).toContain(line);
    expect(selection.toString()).not.toContain('example.ts');
    expect(selection.toString()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selection.toString()).not.toContain('FILE_TREE_SENTINEL');
    expect(selection.toString()).not.toContain(CHAT_ANSWER);
  });

  it('selects only the file content from the menu path when a panel tab has focus', async () => {
    const tab = screen.getByRole('button', { name: 'PANEL_TAB_SENTINEL' });
    tab.focus();
    pointerDown(tab);

    await rig.pane.selectAllRegion(document.activeElement);

    const selection = window.getSelection()!;
    expect(selection.isCollapsed).toBe(false);
    for (const line of FILE_LINES) expect(selection.toString()).toContain(line);
    expect(selection.toString()).not.toContain('example.ts');
    expect(selection.toString()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selection.toString()).not.toContain('FILE_TREE_SENTINEL');
    expect(selection.toString()).not.toContain(CHAT_ANSWER);
  });

  it('leaves native input select-all inside the right panel untouched', async () => {
    const input = document.createElement('input');
    input.value = 'search text';
    panel.querySelector('.global-preview')!.append(input);
    input.focus();
    pointerDown(input);

    const event = pressSelectAll(input);
    await nextTick();

    expect(event.defaultPrevented).toBe(false);
    expect(selectedText()).not.toContain(FILE_LINES[0]!);
  });

  it('still selects the chat transcript when attending to the main conversation', async () => {
    pointerDown(screen.getByText(CHAT_ANSWER));

    const event = pressSelectAll(document.body);
    await nextTick();
    await settle();

    expect(event.defaultPrevented).toBe(true);
    expect(selectedText()).toContain(CHAT_ANSWER);
    expect(selectedText()).not.toContain(FILE_LINES[0]!);
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
  });
});

describe('right panel select-all scope across panel states', () => {
  it('scopes select-all to the error message in file preview error state', async () => {
    await openWorkspace(() => h(FilePreview, {
      file: null,
      loading: false,
      error: 'FILE_ERROR_SENTINEL',
      closable: true,
      displayPath: '/workspace/src/missing-file.ts',
      treeAvailable: true,
      treeOpen: true,
    }, {
      sidebar: () => h('div', { class: 'tree-list' }, 'FILE_TREE_SENTINEL'),
    }));

    pointerDown(screen.getByText('FILE_ERROR_SENTINEL'));
    pressSelectAll(document.body);
    await nextTick();

    expect(selectedText()).toContain('FILE_ERROR_SENTINEL');
    expect(selectedText()).not.toContain('missing-file.ts');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain('FILE_TREE_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('scopes select-all to the loading indicator in file preview loading state', async () => {
    await openWorkspace(() => h(FilePreview, {
      file: null,
      loading: true,
      displayPath: '/workspace/src/loading-file.ts',
    }));

    pointerDown(panel.querySelector('.fp-loading')!);
    const event = pressSelectAll(document.body);
    await nextTick();

    expect(event.defaultPrevented).toBe(true);
    expect(selectedText()).not.toContain('loading-file.ts');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('selects only the side chat transcript without the side chat composer', async () => {
    await openWorkspace(() => h('div', { class: 'sc' }, [
      h('div', { class: 'sc-body', 'data-panel-content': '' }, [
        h('div', { class: 'chat' }, [
          h('p', 'SIDE_QUESTION_SENTINEL'),
          h('p', 'SIDE_CHAT_REPLY_SENTINEL'),
        ]),
      ]),
      h('div', { class: 'sc-composer' }, [
        h('div', { class: 'composer-placeholder' }, 'SIDE_COMPOSER_PLACEHOLDER_SENTINEL'),
      ]),
    ]));

    pointerDown(screen.getByText('SIDE_CHAT_REPLY_SENTINEL'));
    pressSelectAll(document.body);
    await nextTick();

    expect(selectedText()).toContain('SIDE_CHAT_REPLY_SENTINEL');
    expect(selectedText()).not.toContain('SIDE_COMPOSER_PLACEHOLDER_SENTINEL');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('scopes select-all to the changed-file list in the Changes panel', async () => {
    await openWorkspace(changesPanel, changedFiles([{ path: 'src/diff-list-sentinel.ts', indexStatus: 'modified', worktreeStatus: 'unchanged' }]));
    await vi.waitFor(() => { expect(panel.querySelector('.cp-list .cfc-path')).not.toBeNull(); });

    pointerDown(panel.querySelector('.cp-list .cfc-path')!);
    pressSelectAll(document.body);
    await nextTick();

    expect(selectedText()).toContain('diff-list-sentinel.ts');
    expect(selectedText()).not.toContain('header-branch-sentinel');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('scopes select-all to the changed-file tree in the Changes panel', async () => {
    await openWorkspace(changesPanel, changedFiles([{ path: 'src/diff-tree-sentinel.ts', indexStatus: 'added', worktreeStatus: 'unchanged' }]));
    await vi.waitFor(() => { expect(panel.querySelector('.ctree .ctree-row.is-file .ctree-name')).not.toBeNull(); });

    pointerDown(panel.querySelector('.ctree .ctree-row.is-file .ctree-name')!);
    pressSelectAll(document.body);
    await nextTick();

    expect(selectedText()).toContain('diff-tree-sentinel.ts');
    expect(selectedText()).not.toContain('header-branch-sentinel');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('scopes select-all to the empty state in the Changes clean state', async () => {
    await openWorkspace(changesPanel, changedFiles([]));
    await vi.waitFor(() => { expect(panel.querySelector('.cp-body .cp-empty')).not.toBeNull(); });

    pointerDown(panel.querySelector('.cp-body .cp-empty')!);
    const event = pressSelectAll(document.body);
    await nextTick();

    expect(event.defaultPrevented).toBe(true);
    expect(selectedText()).not.toContain('header-branch-sentinel');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('scopes select-all to command and output in Bash sub-agent panels', async () => {
    await openWorkspace(() => h(AgentPanel, {
      member: {
        id: 'bash-1',
        name: 'Bash helper',
        kind: 'bash',
        phase: 'completed',
        status: 'completed',
        prompt: 'echo BASH_COMMAND_SENTINEL',
        outputLines: ['BASH_OUTPUT_SENTINEL'],
      },
      turns: [],
      running: false,
      loading: false,
      loadError: false,
      hasMore: false,
      loadingMore: false,
      loadMoreError: false,
    }));

    pointerDown(panel.querySelector('.bp-output-inner')!);
    pressSelectAll(document.body);
    await nextTick();

    expect(selectedText()).toContain('BASH_COMMAND_SENTINEL');
    expect(selectedText()).toContain('BASH_OUTPUT_SENTINEL');
    expect(selectedText()).not.toContain('PANEL_TAB_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });

  it('falls back to selecting the panel for tabs without a marked content region', async () => {
    await openWorkspace(() => h('div', { class: 'unmarked-panel' }, 'UNMARKED_PANEL_SENTINEL'));

    pointerDown(screen.getByText('UNMARKED_PANEL_SENTINEL'));
    pressSelectAll(document.body);
    await nextTick();

    expect(selectedText()).toContain('UNMARKED_PANEL_SENTINEL');
    expect(selectedText()).not.toContain(CHAT_ANSWER);
  });
});

describe('select-all scope contracts', () => {
  it('marks primary content regions in right panel components', () => {
    expect(filePreviewSource).toMatch(/class="fp-empty fp-error"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-empty"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-loading"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-body"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-body fp-code"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-body fp-pdf-wrap"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-body fp-table-wrap"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-body fp-image-wrap"[^>]*data-panel-content/);
    expect(filePreviewSource).toMatch(/class="fp-body fp-binary-wrap"[^>]*data-panel-content/);
    expect(sideChatPanelSource).toMatch(/class="sc-body"[^>]*data-panel-content/);
    expect(agentDetailPanelSource).toMatch(/class="agent-transcript"[^>]*data-panel-content/);
    expect(compactionPanelSource).toMatch(/class="cp-scroll"[^>]*data-panel-content/);
    expect(compactionPanelSource).toMatch(/class="cp-empty"[^>]*data-panel-content/);
    expect(turnDiffPanelSource).toMatch(/class="td-body"[^>]*data-panel-content/);
    expect(changesPanelSource).toMatch(/class="cp-body"[^>]*data-panel-content/);
  });

  it('keeps UI metadata and error action buttons out of text selections', () => {
    expect(chatPaneSource).toMatch(/\.u-meta\s*\{[^}]*user-select: none;/);
    expect(chatPaneSource).toMatch(/\.a-msg-ft\s*\{[^}]*user-select: none;/);
    expect(filePreviewSource).toMatch(/\.fp-error\s*:deep\(\.ui-button\)\s*\{[^}]*user-select: none;/);
  });

  it('keeps transient indicators, dividers, and queue controls out of chat selections', () => {
    expect(workingIndicatorSource).toMatch(/\.working-indicator\s*\{[^}]*user-select: none;/);
    expect(chatPaneSource).toMatch(/\.sending-placeholder\s*\{[^}]*user-select: none;/);
    expect(chatPaneSource).toMatch(/\.compact-divider\s*\{[^}]*user-select: none;/);
    expect(turnFailedCardSource).toMatch(/\.turn-failed\s*:deep\(\.ui-button\)\s*\{[^}]*user-select: none;/);
    expect(chatPaneSource).toMatch(/\.q-head\s*\{[^}]*user-select: none;/);
    expect(chatPaneSource).toMatch(/\.q-send\s*\{[^}]*user-select: none;/);
    expect(chatPaneSource).toMatch(/\.q-grip\s*\{[^}]*user-select: none;/);
  });

  it('routes terminal menu select-all to the terminal buffer before textarea selection', () => {
    const fnStart = appMenuSource.indexOf('function selectAllFromMenu()');
    const fnEnd = appMenuSource.indexOf('function undoRedoFromMenu', fnStart);
    const body = appMenuSource.slice(fnStart, fnEnd);
    expect(body.indexOf('selectAllTerminalIn')).toBeGreaterThanOrEqual(0);
    expect(body.indexOf('selectAllTerminalIn')).toBeLessThan(body.indexOf('HTMLTextAreaElement'));
  });
});

