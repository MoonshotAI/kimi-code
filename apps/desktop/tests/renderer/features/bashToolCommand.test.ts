// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import { ResolveDetachableTaskKey } from '../../../src/renderer/client/contracts';
import type { ToolCall } from '../../../src/renderer/core/client/types';
import BashTool from '../../../src/renderer/features/chat/tool-calls/BashTool.vue';

const LONG_COMMAND = `rg --hidden --glob '!node_modules' --glob '!dist' -n "resolveToolRenderer" packages apps | head -n 40 && echo "done scanning the workspace for the tool renderer registry"`;
const LONG_TOKEN_COMMAND = `curl -sSL https://example.com/download?payload=${'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo'.repeat(6)}`;

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

function tool(command: string, over: Partial<ToolCall> = {}): ToolCall {
  return {
    id: 'bash-1',
    name: 'Bash',
    arg: JSON.stringify({ command, cwd: '/repo' }),
    status: 'ok',
    output: ['ok'],
    ...over,
  } as ToolCall;
}

function mount(
  target: ToolCall,
  locale: 'en' | 'zh' = 'en',
  history?: Map<string, unknown>,
  options: { detachable?: boolean; onDetach?: (id: string) => void } = {},
): HTMLElement {
  app = createApp({ render: () => h(BashTool, { tool: target, onDetach: options.onDetach }) });
  const i18n = createKimiI18n({ locale });
  app.use(i18n);
  if (options.detachable) app.provide(ResolveDetachableTaskKey, () => true);
  if (history) app.provide(HistoryStateKey, history);
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return host;
}

it('shows the Bash command supplied as CommandLine', () => {
  const panel = mount(tool('', { arg: JSON.stringify({ CommandLine: 'git status' }) }));
  expect(panel.textContent).toContain('git status');
  expect(panel.textContent).not.toContain('CommandLine');
});

async function copyFrom(panel: Element): Promise<string[]> {
  const writes: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const clipboard = { async writeText(text: string) { writes.push(text); } };
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  vi.useFakeTimers();
  try {
    panel.querySelector<HTMLButtonElement>('.tp-hover-actions button[aria-label="Copy"]')!.click();
    await vi.runAllTimersAsync();
    return writes;
  } finally {
    vi.useRealTimers();
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
}

function commandRows(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.bash-cmd .hl-row'), (row) => row.textContent ?? '');
}

async function expand(root: HTMLElement): Promise<void> {
  root.querySelector<HTMLButtonElement>('button.tl-car')!.click();
  await nextTick();
}

function styles(rel: string): string {
  const sfc = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  return Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join('\n');
}

describe('bash tool command', () => {
  it('shows the whole command in the expanded panel', async () => {
    const root = mount(tool(LONG_COMMAND));
    expect(root.querySelector('.tl-body')!.classList.contains('open')).toBe(false);
    expect(root.querySelector('.bash-cmd .hl-code')).toBeNull();
    await expand(root);
    expect(root.querySelector('.tl-body')!.classList.contains('open')).toBe(true);
    expect(root.querySelector<HTMLElement>('.bash-cmd')!.textContent).toBe(LONG_COMMAND);
  });

  async function expectCommandShown(root: HTMLElement, command: string): Promise<void> {
    expect(root.querySelector('.tl-body')!.classList.contains('open')).toBe(true);
    await nextTick();
    expect(commandRows(root)).toEqual([command]);
    const viewport = root.querySelector<HTMLElement>('.bash-cmd')!;
    expect(viewport.classList.contains('md-code-scroll-viewport')).toBe(false);
    expect(root.querySelector('.md-code-scrollbar')).toBeNull();
  }

  it('renders the command when the tool call mounts already expanded', async () => {
    const root = mount(tool('ls -la', { defaultExpanded: true }));
    await expectCommandShown(root, 'ls -la');
  });

  it('renders the command when the expanded state is restored from history', async () => {
    const history = new Map<string, unknown>([['tool:bash-1:open', true]]);
    const root = mount(tool('ls -la'), 'en', history);
    await expectCommandShown(root, 'ls -la');
  });

  it('renders the command when history reopens a call that was collapsed before', async () => {
    const history = new Map<string, unknown>([['tool:bash-1:open', false]]);
    let root = mount(tool('ls -la'), 'en', history);
    expect(root.querySelector('.bash-cmd .hl-code')).toBeNull();
    await expand(root);
    expect(history.get('tool:bash-1:open')).toBe(true);
    app!.unmount();
    app = null;
    host.replaceChildren();
    root = mount(tool('ls -la'), 'en', history);
    await expectCommandShown(root, 'ls -la');
  });

  it('renders the command when a default expansion arrives after mount', async () => {
    const target = reactive(tool('', { arg: '', status: 'running', output: [] }));
    const root = mount(target);
    target.arg = JSON.stringify({ command: 'ls -la', cwd: '/repo' });
    target.defaultExpanded = true;
    await nextTick();
    await expectCommandShown(root, 'ls -la');
  });

  it('keeps line breaks and indentation of a multi-line command', async () => {
    const command = 'set -euo pipefail\nfor file in *.log; do\n  wc -l "$file"\ndone';
    const root = mount(tool(command));
    await expand(root);
    expect(commandRows(root)).toEqual(command.split('\n'));
  });

  it('shows an unbroken long token in full', async () => {
    const root = mount(tool(LONG_TOKEN_COMMAND));
    await expand(root);
    expect(root.querySelector<HTMLElement>('.bash-cmd')!.textContent).toBe(LONG_TOKEN_COMMAND);
  });

  it('copies the exact command from the command box copy button', async () => {
    const command = 'set -euo pipefail\nfor file in *.log; do\n  wc -l "$file"\ndone';
    const root = mount(tool(command));
    await expand(root);
    const block = root.querySelector<HTMLElement>('.bash-cmd')!;
    expect(await copyFrom(block.closest('.tp')!)).toEqual([command]);
  });

  it('highlights the command as bash', async () => {
    const root = mount(tool('echo "hello" | grep -n hello > out.txt'));
    await expand(root);
    const code = root.querySelector<HTMLElement>('.bash-cmd .hl-code')!;
    await vi.waitFor(
      () => {
        const colored = Array.from(code.querySelectorAll<HTMLElement>('.hl-text span')).filter((span) => span.style.color);
        expect(new Set(colored.map((span) => span.style.color)).size).toBeGreaterThan(1);
      },
      { timeout: 10000 },
    );
    expect(commandRows(root)).toEqual(['echo "hello" | grep -n hello > out.txt']);
  });

  it('combines command and output inside one hairline panel with a divider and cwd footer', async () => {
    const root = mount(tool(LONG_COMMAND));
    await expand(root);
    const panel = root.querySelector<HTMLElement>('.tl-body .bash-boxes')!;
    expect(panel.querySelector('.tp > .tp')).toBeNull();
    const sections = Array.from(panel.querySelectorAll<HTMLElement>(':scope > .tp'));
    expect(sections).toHaveLength(2);
    const [commandSection, outputSection] = sections;
    expect(commandSection.querySelector('.bash-cmd')!.textContent).toBe(LONG_COMMAND);
    expect(commandSection.querySelector('.op')).toBeNull();
    expect(outputSection.querySelector('.bash-cmd')).toBeNull();
    expect(outputSection.querySelector('.op')!.textContent).toBe('ok');
    expect(outputSection.classList.contains('has-divider')).toBe(true);
    expect(panel.querySelector('.bash-cwd')?.textContent).toBe('cwd/repo');
    expect(Array.from(panel.querySelectorAll('.tp-title'))).toHaveLength(0);
  });

  it('omits the divider when there is no command', async () => {
    const root = mount(tool('', { arg: JSON.stringify({ cwd: '/repo' }) }));
    await expand(root);
    const panel = root.querySelector<HTMLElement>('.bash-boxes')!;
    const sections = panel.querySelectorAll<HTMLElement>(':scope > .tp');
    expect(sections).toHaveLength(1);
    expect(sections[0].classList.contains('has-divider')).toBe(false);
    expect(sections[0].querySelector('.op')).not.toBeNull();
    expect(root.querySelector('.bash-cmd')).toBeNull();
    expect(panel.querySelector('.bash-cwd')?.textContent).toBe('cwd/repo');
  });

  it('renders the output as plain text with no highlighting', async () => {
    const output = ['#!/bin/bash', 'echo "$HOME" && ls -la', 'done'];
    const root = mount(tool(LONG_COMMAND, { output }));
    await expand(root);
    const body = root.querySelector<HTMLElement>('.tl-body')!;
    const sections = body.querySelectorAll<HTMLElement>('.bash-boxes > .tp');
    const outputSection = sections[1]!;
    expect(outputSection.querySelector('.hl-code')).toBeNull();
    const rows = Array.from(outputSection.querySelectorAll<HTMLElement>('.op > div'));
    expect(rows.map((row) => row.textContent)).toEqual(output);
    for (const row of rows) {
      expect(row.childNodes).toHaveLength(1);
      expect(row.firstChild?.nodeType).toBe(3);
    }
  });

  it('shows the program name instead of the full raw command while running', async () => {
    const root = mount(tool('bash -lc "pnpm --filter app test --runInBand"', { status: 'running' }));
    expect(root.querySelector('.tl-lead .tl-name')!.textContent).toBe('Running pnpm');
  });

  it('leaves the collapsed strip a single truncated line', async () => {
    const root = mount(tool(LONG_COMMAND));
    const strip = root.querySelector<HTMLElement>('.tl-lead .tl-mono')!;
    expect(strip.textContent).toBe(LONG_COMMAND);
  });

  it('keeps the command preview visible in both collapsed and expanded states', async () => {
    const root = mount(tool(LONG_COMMAND, { timing: '0.4s' }));
    expect(root.querySelector('.tl-lead .tl-mono')?.textContent).toBe(LONG_COMMAND);
    expect(root.querySelector('.tl-tail')?.textContent ?? '').toBe('');
    await expand(root);
    expect(root.querySelector('.tl-lead .tl-mono')?.textContent).toBe(LONG_COMMAND);
    await expand(root);
    expect(root.querySelector('.tl-lead .tl-mono')?.textContent).toBe(LONG_COMMAND);
  });

  it('renders program label and args preview only for long running commands and falls back to running status', async () => {
    const root = mount(tool('pnpm test --runInBand --reporter=verbose --filter @moonshot-ai/kimi-code-desktop', { status: 'running' }));
    expect(root.querySelector('.tl-lead .tl-name')?.textContent).toBe('Running pnpm');
    expect(root.querySelector('.tl-lead')?.textContent?.trim()).toBe('Running pnpm');
  });

  it('falls back to the running status label when program is not parsed yet', () => {
    const root = mount(tool('', { status: 'running', arg: '{"command":"' }), 'zh');
    expect(root.querySelector('.tl-lead .tl-name')?.textContent).toBe('运行中');
  });

  it('renders to-background as a trailing text button that emits detach', () => {
    const onDetach = vi.fn();
    const root = mount(tool('pnpm dev', { status: 'running' }), 'zh', undefined, { detachable: true, onDetach });
    const btn = root.querySelector<HTMLButtonElement>('.tl-tail button.tl-detach')!;
    expect(btn.textContent?.trim()).toBe('转后台');
    expect(btn.querySelector('svg')).toBeNull();
    btn.click();
    expect(onDetach).toHaveBeenCalledExactlyOnceWith('bash-1');
  });

  it('leaves the command unwrapped by default and toggles wrapping from the panel hover actions', async () => {
    const root = mount(tool(LONG_TOKEN_COMMAND));
    await expand(root);
    const code = () => root.querySelector<HTMLElement>('.bash-cmd .hl-code')!;
    const commandSection = root.querySelector<HTMLElement>('.bash-cmd')!.closest('.tp')!;
    expect(commandSection.querySelector('.tp-head')).toBeNull();
    const actions = commandSection.querySelector<HTMLElement>('.tp-hover-actions')!;
    const buttons = Array.from(actions.querySelectorAll<HTMLButtonElement>('button'));
    expect(buttons).toHaveLength(2);
    const [toggle, copy] = buttons;
    expect(copy.getAttribute('aria-label')).toBe('Copy');
    expect(code().classList.contains('wrap')).toBe(false);
    expect(toggle.getAttribute('aria-label')).toBe('Enable word wrap');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.querySelector('svg')!.dataset.icon).toBe('text-wrap');

    toggle.click();
    await nextTick();
    expect(code().classList.contains('wrap')).toBe(true);
    expect(toggle.getAttribute('aria-label')).toBe('Disable word wrap');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.querySelector('svg')!.dataset.icon).toBe('text-wrap-disabled');
    expect(root.querySelector('.tl-body')!.classList.contains('open')).toBe(true);

    toggle.click();
    await nextTick();
    expect(code().classList.contains('wrap')).toBe(false);
    expect(toggle.getAttribute('aria-label')).toBe('Enable word wrap');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('leaves the output unwrapped by default and toggles it independently of the command', async () => {
    const root = mount(tool(LONG_COMMAND, { output: [LONG_TOKEN_COMMAND, 'done'] }));
    await expand(root);
    const [commandBox, outputBox] = Array.from(root.querySelectorAll<HTMLElement>('.tl-body .tp'));
    const output = outputBox.querySelector<HTMLElement>('.op')!;
    const commandCode = () => commandBox.querySelector<HTMLElement>('.hl-code')!;
    const commandToggle = commandBox.querySelector<HTMLButtonElement>('.tp-hover-actions button')!;
    const outputToggle = outputBox.querySelector<HTMLButtonElement>('.tp-hover-actions button')!;
    const boxes = root.querySelector<HTMLElement>('.bash-boxes')!;
    expect(output.classList.contains('md-code-scroll-viewport')).toBe(false);

    expect(outputBox.querySelectorAll('button')).toHaveLength(2);
    expect(outputBox.querySelector('.tp-hover-actions')!.contains(outputToggle)).toBe(true);
    expect(outputBox.querySelector('.tp-body .tp-hover-actions')).toBeNull();
    expect(outputBox.querySelector(':scope > .tp-hover-actions')).not.toBeNull();
    expect(root.querySelector('.bash-out, .bash-out-wrap')).toBeNull();
    expect(boxes.classList.contains('bash-out-nowrap')).toBe(true);
    expect(outputToggle.getAttribute('aria-label')).toBe('Enable word wrap');
    expect(outputToggle.getAttribute('aria-pressed')).toBe('false');
    expect(outputToggle.querySelector('svg')!.dataset.icon).toBe('text-wrap');

    outputToggle.click();
    await nextTick();
    expect(boxes.classList.contains('bash-out-nowrap')).toBe(false);
    expect(outputToggle.getAttribute('aria-label')).toBe('Disable word wrap');
    expect(outputToggle.getAttribute('aria-pressed')).toBe('true');
    expect(outputToggle.querySelector('svg')!.dataset.icon).toBe('text-wrap-disabled');
    expect(commandCode().classList.contains('wrap')).toBe(false);
    expect(commandToggle.getAttribute('aria-pressed')).toBe('false');

    commandToggle.click();
    await nextTick();
    expect(commandCode().classList.contains('wrap')).toBe(true);
    expect(boxes.classList.contains('bash-out-nowrap')).toBe(false);

    outputToggle.click();
    await nextTick();
    expect(boxes.classList.contains('bash-out-nowrap')).toBe(true);
    expect(commandCode().classList.contains('wrap')).toBe(true);
    expect(root.querySelector('.tl-body')!.classList.contains('open')).toBe(true);
    expect(output.classList.contains('md-code-scroll-viewport')).toBe(false);
    expect(output.parentElement!.classList.contains('md-code-scroll-host')).toBe(false);
  });

  it('copies the full output from the panel hover copy button placed after the wrap toggle', async () => {
    const output = Array.from({ length: 40 }, (_, i) => `line ${i + 1}  ${'x'.repeat(i)}`);
    const root = mount(tool(LONG_COMMAND, { output }));
    await expand(root);
    const [commandBox, outputBox] = Array.from(root.querySelectorAll<HTMLElement>('.tl-body .tp'));
    const labels = (box: HTMLElement) => Array.from(box.querySelectorAll('.tp-hover-actions button'), (b) => b.getAttribute('aria-label'));
    expect(labels(commandBox)).toEqual(['Enable word wrap', 'Copy']);
    expect(labels(outputBox)).toEqual(['Enable word wrap', 'Copy']);
    expect(await copyFrom(outputBox)).toEqual([output.join('\n')]);
  });

  it('shows the waiting text without buttons while a command has no output yet', async () => {
    const root = mount(tool(LONG_COMMAND, { status: 'running', output: [] }));
    await expand(root);
    const outputBox = root.querySelectorAll<HTMLElement>('.tl-body .bash-boxes > .tp')[1]!;
    expect(outputBox.querySelector('.tp-head')).toBeNull();
    expect(outputBox.querySelector('.tp-body .op-empty')!.textContent).toBe('Waiting for output…');
    expect(outputBox.querySelector('button')).toBeNull();
  });

  it('pads each unwrapped output row itself so the inset survives horizontal scrolling', async () => {
    const root = mount(tool(LONG_COMMAND, { output: [LONG_TOKEN_COMMAND, 'ok'] }));
    await expand(root);
    const rows = Array.from(root.querySelectorAll<HTMLElement>('.bash-boxes.bash-out-nowrap .op > div'));
    expect(rows.map((row) => row.textContent)).toEqual([LONG_TOKEN_COMMAND, 'ok']);
    expect(rows.every((row) => row.parentElement!.classList.contains('op'))).toBe(true);
  });

  it('keeps bash command and output on native scroll containers without Markdown overlay bars', async () => {
    const root = mount(tool(LONG_COMMAND, { output: ['ok'] }));
    await expand(root);
    await nextTick();
    const command = root.querySelector<HTMLElement>('.bash-cmd')!;
    const output = root.querySelector<HTMLElement>('.tp-body > .op')!;
    expect(root.querySelector('.md-code-scrollbar')).toBeNull();
    for (const viewport of [command, output]) {
      expect(viewport.classList.contains('md-code-scroll-viewport')).toBe(false);
      expect(viewport.parentElement!.classList.contains('md-code-scroll-host')).toBe(false);
      expect(viewport.closest('.tp')!.querySelector(':scope > .tp-hover-actions')).not.toBeNull();
      expect(viewport.querySelector('.tp-hover-actions')).toBeNull();
    }
    const commandActions = command.closest('.tp')!.querySelector(':scope > .tp-hover-actions');
    const outputActions = output.closest('.tp')!.querySelector(':scope > .tp-hover-actions');
    expect(commandActions).not.toBe(outputActions);
  });

  it('pads the compact head equally above and below and spaces the icon glyphs evenly', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const tokens = readFileSync(resolve(here, '../../../src/renderer/ui/style.css'), 'utf8');
    const px = (name: string) => Number(new RegExp(`${name}: (\\d+)px;`).exec(tokens)![1]);
    const css = styles('../../../src/renderer/features/chat/tool-calls/ToolPanel.vue');
    const head = /\.tp\.flush\.compact \.tp-head \{([^}]*)\}/.exec(css)![1];
    const [top, right, bottom, left] = /padding: ([^;]+);/.exec(head)![1].split(' ');
    expect(top).toBe(bottom);
    expect(right).toBe(top);
    expect(left).toBe('var(--space-3)');
    expect(top).toBe('var(--space-1-5)');
    const p = px('--space-1-5');
    const inset = (px('--icon-button-sm') - px('--p-ic-md')) / 2;
    const boxGap = p - inset;
    expect(p).toBeLessThan(px('--space-2'));
    expect(boxGap).toBeGreaterThanOrEqual(0);
    const glyphTop = p + inset;
    const glyphRight = p + inset;
    const glyphGap = inset + boxGap + inset;
    expect([glyphTop, glyphRight, glyphGap]).toEqual([11, 11, 11]);
    expect(head).toContain('gap: calc(var(--space-1-5) - var(--tp-glyph-inset));');
    expect(/\.tp-head \{([^}]*)\}/.exec(css)![1]).toContain('align-items: center');
  });
});

describe('mobile default wrap for bash commands and output', () => {
  const originalUA = window.navigator.userAgent;
  afterEach(() => {
    Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUA });
  });

  it('enables command and output wrap by default on phones while keeping toggles working', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    const root = mount(tool(LONG_COMMAND, { output: [LONG_COMMAND] }));
    await expand(root);

    expect(root.querySelector('.bash-cmd .hl-code')?.classList.contains('wrap')).toBe(true);
    expect(root.querySelector('.bash-boxes')?.classList.contains('bash-out-nowrap')).toBe(false);

    const btns = root.querySelectorAll<HTMLButtonElement>('button[aria-label="Disable word wrap"]');
    expect(btns.length).toBe(2);
    btns[0]!.click();
    await nextTick();
    expect(root.querySelector('.bash-cmd .hl-code')?.classList.contains('wrap')).toBe(false);
  });
});

describe('bash failure severity', () => {
  it('shows a neutral exit 1 status in place of an error icon for benign git diff exit 1', async () => {
    const root = mount(tool('git diff', { status: 'error', output: ['', 'Command failed with exit code: 1.'] }));
    const statusEl = root.querySelector<HTMLElement>('.tl-lead [role="status"]')!;
    expect(statusEl.textContent).toBe('· exit 1');
    expect(statusEl.getAttribute('aria-label')).toBe('exit 1');
    expect(statusEl.classList.contains('tl-status-dim')).toBe(true);
    expect(root.querySelectorAll('.tl-lead [role="status"]')).toHaveLength(1);
  });

  it('shows a localized error status with tooltip for real failures', async () => {
    const root = mount(tool('pnpm test', { status: 'error', output: ['Command failed with exit code: 1.'] }), 'zh');
    const statusEl = root.querySelector('.tl-lead .tl-status.error')!;
    expect(statusEl.getAttribute('aria-label')).toBe('失败');
    expect(statusEl.querySelector('svg')).not.toBeNull();
  });
});
