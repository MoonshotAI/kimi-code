// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { APPROVED_EXCLUSIONS } from './tuiParityLedger';
import { createApp, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { UndoChoice } from '@moonshot-ai/app-client/lib';

import StartPermissionDialog from '../../src/renderer/components/dialogs/StartPermissionDialog.vue';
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
  const source = readFileSync('src/renderer/App.vue', 'utf8');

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

describe('StartPermissionDialog', () => {
  async function mount(allowManual: boolean) {
    host = document.createElement('div');
    document.body.append(host);
    const onSelect = vi.fn<(choice: 'auto' | 'yolo' | 'manual') => void>();
    const onClose = vi.fn<() => void>();
    app = createApp({
      render: () =>
        h(StartPermissionDialog, {
          open: true,
          title: 'Start with approvals on?',
          notice: 'Choose the permission mode for this run.',
          current: 'manual',
          allowManual,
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

  function choices(): HTMLButtonElement[] {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('[data-choice]'));
  }

  it('offers auto, yolo, and manual when approval-bearing runs may start in place', async () => {
    await mount(true);
    expect(choices().map((button) => button.dataset.choice)).toEqual(['auto', 'yolo', 'manual']);
  });

  it('hides manual when the current mode is yolo', async () => {
    await mount(false);
    expect(choices().map((button) => button.dataset.choice)).toEqual(['auto', 'yolo']);
  });

  it('emits the chosen mode', async () => {
    const { onSelect } = await mount(true);
    choices()[1]?.click();
    await nextTick();
    expect(onSelect).toHaveBeenCalledWith('yolo');
  });

  it('closes without a choice from the cancel button', async () => {
    const { onClose } = await mount(true);
    const cancel = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Cancel',
    );
    cancel?.click();
    await nextTick();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('start permission parity wiring', () => {
  const source = readFileSync('src/renderer/App.vue', 'utf8');

  it('asks for a permission mode before starting swarm, hello-world, and goal', () => {
    expect(source).toContain("askStartPermission({ kind: 'swarm'");
    expect(source).toContain("askStartPermission({ kind: 'hello-world'");
    expect(source).toContain("kind: 'goal'");
    expect(source).toContain('<StartPermissionDialog');
  });
});

describe('hello-world and spec status panel wiring', () => {
  const source = readFileSync('src/renderer/App.vue', 'utf8');

  it('opens dedicated panels for /hello-world status and /spec status', () => {
    expect(source).toContain('<HelloWorldStatusDialog');
    expect(source).toContain('<SpecStatusDialog');
    expect(source).toContain('showHelloWorldDialog.value = true');
    expect(source).toContain('showSpecDialog.value = true');
  });
});

describe('tower status parity wiring', () => {
  const source = readFileSync('src/renderer/App.vue', 'utf8');

  it('reads Tower status through the API instead of sending a model prompt', () => {
    const start = source.indexOf("if (cmd === '/tower' || cmd.startsWith('/tower '))");
    expect(start).toBeGreaterThan(-1);
    const branch = source.slice(start, source.indexOf("if (cmd === '/goal'", start));
    const statusStart = branch.indexOf("else if (arg === 'status')");
    const statusEnd = branch.indexOf("else if (arg === 'teardown')");
    expect(statusStart).toBeGreaterThan(-1);
    expect(statusEnd).toBeGreaterThan(statusStart);
    const statusBranch = branch.slice(statusStart, statusEnd);
    expect(statusBranch).toContain('getSessionTowerStatus');
    expect(statusBranch).not.toContain('TOWER_STATUS_PROMPT');
    expect(statusBranch).not.toContain('sendTowerPrompt');
  });
});

describe('advisor and add-dir parity wiring', () => {
  const appSource = readFileSync('src/renderer/App.vue', 'utf8');
  const slashSource = readFileSync('../../packages/app-core/src/lib/slashCommands.ts', 'utf8');

  function slice(startMarker: string, endMarker: string): string {
    const start = appSource.indexOf(startMarker);
    expect(start).toBeGreaterThan(-1);
    const end = appSource.indexOf(endMarker, start);
    expect(end).toBeGreaterThan(start);
    return appSource.slice(start, end);
  }

  const advisorBranch = slice("if (cmd === '/advisor'", "if (cmd === '/add-dir'");

  function within(startMarker: string, endMarker: string): string {
    const start = advisorBranch.indexOf(startMarker);
    expect(start).toBeGreaterThan(-1);
    const end = advisorBranch.indexOf(endMarker, start);
    expect(end).toBeGreaterThan(start);
    return advisorBranch.slice(start, end);
  }

  it('registers /advisor with an argument hint', () => {
    expect(slashSource).toContain("name: '/advisor'");
    expect(slashSource).toContain("argHint: 'commands.advisor.argHint'");
  });

  it('opens Settings → Agent for bare /advisor without touching the config', () => {
    const branch = within("if (!arg) {", "if (lowerArg === 'off'");
    expect(branch).toContain("openSettingsTab('agent')");
    expect(branch).not.toContain('setAdvisorConfig');
  });

  it('writes the advisor config only for the on and off paths', () => {
    const off = within("if (lowerArg === 'off'", "if (lowerArg === 'status')");
    expect(off).toContain('setAdvisorConfig({ enabled: false })');
    const on = within("if (lowerArg === 'on'", "if (resolveModel(arg) === undefined)");
    expect(on).toContain('setAdvisorConfig({ enabled: true })');
    expect(on).toContain('setAdvisorConfig({ enabled: true, model: currentModel })');
    const alias = advisorBranch.slice(advisorBranch.indexOf("if (resolveModel(arg) === undefined)"));
    expect(alias).not.toContain('setAdvisorConfig');
  });

  it('resolves the current model, rejects the dash sentinel, and falls back to Settings', () => {
    const on = within("if (lowerArg === 'on'", "if (resolveModel(arg) === undefined)");
    expect(on).toContain("currentModelId !== '—'");
    expect(advisorBranch).toContain('client.models.value.find');
    expect(advisorBranch).toContain('activeModels.value.find');
    expect(on).toContain("openSettingsTab('agent')");
  });

  it('validates /effort against the current model instead of a fixed ladder', () => {
    const body = slice("if (cmd === '/effort'", "if (cmd === '/permission'");
    expect(body).toContain('segmentsFor(model)');
    expect(body).toContain("t('commands.effort.unsupported'");
    expect(body).not.toContain("const levels: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']");
  });

  it('warns on an unknown advisor alias instead of opening Settings', () => {
    const alias = advisorBranch.slice(advisorBranch.indexOf("if (resolveModel(arg) === undefined)"));
    const warning = alias.slice(0, alias.indexOf('return;'));
    expect(warning).toContain("t('commands.advisor.unknownModel', { model: arg })");
    expect(warning).not.toContain("openSettingsTab('agent')");
  });

  it('lists additional dirs for /add-dir list instead of adding a path', () => {
    const branch = slice("if (cmd === '/add-dir'", 'const wsId = client.activeWorkspaceId.value');
    expect(branch).toContain("dirPath.toLowerCase() === 'list'");
    expect(branch).toContain('visibleWorkspace.value?.additionalDirs');
    expect(branch).toContain("t('commands.addDir.listTitle')");
    expect(branch).not.toContain('addWorkspaceDir');
  });
});

describe('worktree parity wiring', () => {
  const appSource = readFileSync('src/renderer/App.vue', 'utf8');
  const menuSource = readFileSync(
    '../../packages/app-components/src/sidebar/WorkspaceMenu.vue',
    'utf8',
  );
  const contractsSource = readFileSync('../../packages/app-client/src/contracts.ts', 'utf8');
  const slashSource = readFileSync('../../packages/app-core/src/lib/slashCommands.ts', 'utf8');

  it('registers /worktree and opens it from an if branch before the switch', () => {
    expect(slashSource).toContain("name: '/worktree'");
    expect(appSource).toContain("if (cmd === '/worktree' || cmd.startsWith('/worktree '))");
    const branch = appSource.slice(
      appSource.indexOf("if (cmd === '/worktree' || cmd.startsWith('/worktree '))"),
      appSource.indexOf('switch (cmd)', appSource.indexOf("if (cmd === '/worktree' || cmd.startsWith('/worktree '))")),
    );
    expect(branch).toContain('showWorktreeDialog.value = true');
    expect(branch).toContain("t('commands.worktree.usage')");
  });

  it('mounts the dialog and hands selection and move results to the client', () => {
    expect(appSource).toContain('<WorktreeDialog');
    expect(appSource).toContain(':workspace="worktreeWorkspace"');
    expect(appSource).toContain('@session-opened="(id) => client.selectSession(id)"');
    expect(appSource).toContain('@session-moved="(id) => client.reloadSession(id)"');
  });

  it('opens worktrees from the workspace menu through the contracts opener', () => {
    expect(contractsSource).toContain('registerWorktreeOpener');
    expect(contractsSource).toContain('openWorktrees');
    expect(menuSource).toContain('openWorktrees');
    expect(menuSource).toContain("t('worktree.menu')");
    expect(appSource).toContain('registerWorktreeOpener');
    expect(appSource).toContain('workspaces.workspaceById.get(workspaceId)');
  });
});

function missingCommandMappings(
  registry: string,
  slash: string,
  approved: ReadonlySet<string>,
): string[] {
  const names = new Set<string>();
  for (const match of slash.matchAll(/name: '\/([^']+)'/g)) names.add(match[1] ?? '');
  const start = slash.indexOf('SLASH_COMMAND_ALIASES');
  const end = slash.indexOf('};', start);
  const aliases = new Map<string, string>();
  for (const match of slash.slice(start, end).matchAll(/'\/?([^']+)':\s*'\/?([^']+)'/g)) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) aliases.set(key, value);
  }
  const missing: string[] = [];
  for (const match of registry.matchAll(/name: '([^']+)',\s*aliases: \[([^\]]*)\]/g)) {
    const name = match[1];
    const aliasText = match[2];
    if (name === undefined || aliasText === undefined) continue;
    if (approved.has(name)) continue;
    if (!names.has(name) && !aliases.has(name)) missing.push(`/${name}`);
    for (const aliasMatch of aliasText.matchAll(/'([^']+)'/g)) {
      const alias = aliasMatch[1];
      if (alias === undefined) continue;
      if (!names.has(alias) && !aliases.has(alias)) missing.push(`/${alias} (${name})`);
    }
  }
  return missing;
}

describe('TUI command and alias parity', () => {
  const registry = readFileSync('../../apps/kimi-code/src/tui/commands/registry.ts', 'utf8');
  const slash = readFileSync('../../packages/app-core/src/lib/slashCommands.ts', 'utf8');

  it('maps every TUI command and alias to the Vue command list', () => {
    expect(missingCommandMappings(registry, slash, new Set(APPROVED_EXCLUSIONS))).toEqual([]);
  });
});
