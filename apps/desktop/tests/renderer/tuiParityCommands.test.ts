// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { UndoChoice } from '@moonshot-ai/app-client/lib';

import UndoSelectorDialog from '../../src/renderer/components/dialogs/UndoSelectorDialog.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

function choice(turnId: string, label: string): UndoChoice {
  return { turnId, label, text: label, attachments: [] };
}

async function mount(choices: readonly UndoChoice[]) {
  host = document.createElement('div');
  document.body.append(host);
  const onSelect = vi.fn<(choice: UndoChoice) => void>();
  const onClose = vi.fn<() => void>();
  app = createApp({
    render: () =>
      h(UndoSelectorDialog, {
        open: true,
        choices,
        onSelect,
        onClose,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  return { onSelect, onClose };
}

function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.undo-selector__row'));
}

function selectedRow(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.undo-selector__row[data-selected="true"]');
}

function searchInput(): HTMLInputElement {
  return document.querySelector<HTMLInputElement>('.undo-selector input')!;
}

async function type(text: string): Promise<void> {
  const input = searchInput();
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

function press(key: string): void {
  searchInput().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

describe('UndoSelectorDialog', () => {
  it('lists every undoable message and preselects the newest one', async () => {
    await mount([choice('turn-a', 'first'), choice('turn-b', 'second'), choice('turn-c', 'third')]);
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['first', 'second', 'third']);
    expect(selectedRow()?.textContent?.trim()).toBe('third');
    expect(document.querySelector('.ui-dialog__title')?.textContent).toBe('Select messages to undo');
  });

  it('narrows the list to the search and reports when nothing matches', async () => {
    await mount([choice('turn-a', 'fix the parser'), choice('turn-b', 'write the docs')]);
    await type('DOCS');
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['write the docs']);
    expect(selectedRow()?.textContent?.trim()).toBe('write the docs');
    await type('nothing here');
    expect(rows()).toHaveLength(0);
    expect(document.querySelector('.ui-empty__title')?.textContent).toBe('No message matches the search.');
  });

  it('moves the selection with the arrow keys and submits it on Enter', async () => {
    const { onSelect } = await mount([choice('turn-a', 'first'), choice('turn-b', 'second')]);
    press('ArrowUp');
    await nextTick();
    expect(selectedRow()?.textContent?.trim()).toBe('first');
    press('ArrowUp');
    await nextTick();
    expect(selectedRow()?.textContent?.trim()).toBe('first');
    press('ArrowDown');
    await nextTick();
    expect(selectedRow()?.textContent?.trim()).toBe('second');
    press('Enter');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'turn-b', text: 'second' }));
  });

  it('submits the clicked message', async () => {
    const { onSelect } = await mount([choice('turn-a', 'first'), choice('turn-b', 'second')]);
    const [firstRow] = rows();
    expect(firstRow?.textContent?.trim()).toBe('first');
    firstRow?.click();
    await nextTick();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'turn-a' }));
  });

  it('says there is nothing to undo when no message can be undone', async () => {
    const { onSelect } = await mount([]);
    expect(rows()).toHaveLength(0);
    expect(document.querySelector('.ui-empty__title')?.textContent).toBe('Nothing to undo.');
    press('Enter');
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('App.vue command wiring', () => {
  const source = readFileSync(fileURLToPath(new URL('../../src/renderer/App.vue', import.meta.url)), 'utf8');

  function block(startMarker: string, endMarker: string): string {
    const start = source.indexOf(startMarker);
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf(endMarker, start);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
  }

  it('submits /workflow through the prompt shaper instead of notifying', () => {
    const body = block("if (cmd === '/workflow' || cmd.startsWith('/workflow '))", '  switch (cmd) {');
    expect(body).toContain('resolveWorkflowCommand(commandArgumentText(cmd, snapshot), t)');
    expect(body).toContain('client.sendPrompt(');
    expect(body).toContain('client.steerPromptDirect(');
    expect(body).not.toContain("t('commands.workflow.summary')");
  });

  it('opens the undo selector for /undo instead of undoing one step', () => {
    const body = block("case '/undo':", "case '/status':");
    expect(body).toContain('openUndoSelector()');
    expect(body).not.toContain('client.undo()');
    expect(source).toContain('<UndoSelectorDialog');
    expect(source).toContain('@select="handleUndoChoice"');
  });

  it('starts the staged run for /hello-world <task>', () => {
    const body = block("if (cmd === '/hello-world' || cmd.startsWith('/hello-world '))", "if (cmd === '/swarm'");
    expect(body).toContain('helloWorldRunSubcommand(arg)');
    expect(body).toContain('await startHelloWorldTask(arg, payload)');
    const start = block('async function startHelloWorldTask(', 'async function handleCommand(');
    expect(start).toContain("client.setHelloWorldMode(true, 'task', task)");
    expect(start).toContain('client.sendPrompt(');
    expect(start).toContain("client.createPromptEnvelope({ text: task })");
  });

  it('normalizes slash aliases and wires /sessions and /spec unknown-subcommand warning', () => {
    const body = block('async function handleCommand(payload: CommandPayload): Promise<void> {', "if (cmd === '/compact'");
    expect(body).toContain('normalizeSlashAlias(rawToken)');
    const sessionsCase = block("case '/sessions':", "case '/fork':");
    expect(sessionsCase).toContain('sidebarRef.value?.openSearch()');
    expect(sessionsCase).toContain('showMobileSwitcher.value = true');
    const specBlock = block("if (cmd === '/spec' || cmd.startsWith('/spec '))", "if (cmd === '/hello-world'");
    expect(specBlock).toContain("t('commands.spec.unknownSubcommand', { subcmd: arg })");
  });
});
