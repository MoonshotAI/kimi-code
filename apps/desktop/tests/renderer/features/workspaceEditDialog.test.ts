// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import WorkspaceEditDialog from '../../../src/renderer/features/dialogs/WorkspaceEditDialog.vue';
import type { AppHost } from '../../../src/renderer/core/api';
import { resetKimiClientDeps, setKimiClientDeps, initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { hostsStore } from '../../../src/renderer/client/stores';
import { getByRole, getByText } from './helpers/dom';



let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({ listHostSshConfig: async () => ({ configPath: '', exists: false, hosts: [] }) } as never));
  setKimiClientDeps({
    t: (key) => key,
  });
  host = document.createElement('div');
  document.body.append(host);
  hostsStore().byId = {};
  hostsStore().loaded = true;
  hostsStore().connecting = {};
});

afterEach(() => {
  app?.unmount();
  app = null;
  resetClientApi();
  resetKimiClientDeps();
  host.remove();
  document.body.innerHTML = '';
});

interface MountOptions {
  mode?: 'create' | 'edit';
  initialName?: string;
  initialDirs?: string[];
  initialHostId?: string;
  pick?: () => Promise<string[]>;
  pickRemote?: (hostId: string, path: string) => Promise<string[]>;
  hosts?: AppHost[];
  manageHosts?: () => void;
  importProjectConfig?: (primary: string, hostId?: string) => Promise<string[] | undefined>;
  enclosingRepoRoot?: (dir: string) => Promise<string | null>;
  busy?: boolean;
  primaryImmutable?: boolean;
}

function mountDialog(opts: MountOptions = {}) {
  const submit = vi.fn();
  const cancel = vi.fn();
  app = createApp({
    render: () =>
      h(WorkspaceEditDialog, {
        mode: opts.mode ?? 'create',
        initialName: opts.initialName,
        initialDirs: opts.initialDirs,
        initialHostId: opts.initialHostId,
        pick: opts.pick ?? (async () => []),
        pickRemote: opts.pickRemote,
        hosts: opts.hosts,
        manageHosts: opts.manageHosts,
        importProjectConfig: opts.importProjectConfig,
        enclosingRepoRoot: opts.enclosingRepoRoot,
        busy: opts.busy,
        primaryImmutable: opts.primaryImmutable,
        onSubmit: submit,
        onCancel: cancel,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return { submit, cancel };
}

function sshHost(id: string, extra: Partial<AppHost> = {}): AppHost {
  return { id, host: `${id}.example.test`, status: 'pending', ...extra };
}

function nameInput(): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>('.ui-dialog .ui-input__control');
  expect(el).not.toBeNull();
  return el!;
}

function dirRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.we-dir-row')];
}

function primaryRow(): HTMLElement | undefined {
  return dirRows().find((row) => row.querySelector('.we-dir-badge') !== null);
}

function submitButton(): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>('.ui-dialog__foot .ui-button--primary');
  expect(el).not.toBeNull();
  return el!;
}

async function setName(value: string): Promise<void> {
  const input = nameInput();
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await nextTick();
}

describe('WorkspaceEditDialog create mode', () => {
  it('prefills the name from the first picked directory', async () => {
    mountDialog({ initialDirs: ['/Users/x/project', '/Users/x/lib'] });
    await nextTick();
    expect(nameInput().value).toBe('project');
    expect(dirRows()).toHaveLength(2);
    expect(primaryRow()?.textContent).toContain('project');
    expect(dirRows()[0]?.querySelector('.we-dir-name')?.classList.contains('we-dir-name--with-host')).toBe(false);
  });

  it('shows a device by its name instead of its id', async () => {
    mountDialog({ hosts: [sshHost('host-a1b2c3d4', { name: 'Build box' })], initialHostId: 'host-a1b2c3d4' });
    await nextTick();
    const drop = document.querySelector('.we-drop')?.textContent ?? '';
    expect(drop).toContain('Build box');
    expect(drop).not.toContain('host-a1b2c3d4');
    expect(document.querySelector('.we-source-select')?.textContent).toContain('Build box');
  });

  it('keeps unconfigured SSH aliases out of the project source list', async () => {
    initClientApi(createFakeKimiWebApi({
        listHostSshConfig: async () => ({ configPath: '/home/me/.ssh/config', exists: true, hosts: [{ alias: 'test', hostName: 'example.test', user: 'dev', port: 22 }] }),
        connectHost: async (id: string) => sshHost(id, { status: 'ready' }),
      } as never));
    setKimiClientDeps({
      t: (key) => key,
    });
    const manageHosts = vi.fn();
    hostsStore().byId = {
      test: sshHost('test', { status: 'ready' }),
      paused: sshHost('paused', { enabled: false }),
      broken: sshHost('broken', { status: 'disconnected', connectError: 'Connection refused' }),
    };
    mountDialog({ hosts: Object.values(hostsStore().byId), manageHosts });
    await nextTick();

    document.querySelector<HTMLButtonElement>('button.we-source-select')!.click();
    await nextTick();
    const options = [...document.querySelectorAll<HTMLButtonElement>('.ui-select__option')];
    expect(options).toHaveLength(5);
    expect(options[1]?.textContent).toContain('test.example.test');
    expect(options[2]?.textContent).toContain('paused');
    expect(options[3]?.textContent).toContain('broken');
    expect(options.some((option) => option.textContent?.includes('dev@example.test'))).toBe(false);
    expect(options.map((option) => option.disabled)).toEqual([false, false, true, true, false]);
    options[4]!.click();
    await nextTick();
    expect(manageHosts).toHaveBeenCalledOnce();
  });

  it('keeps the same host field when no SSH hosts exist', async () => {
    const manageHosts = vi.fn();
    mountDialog({ manageHosts });
    await nextTick();

    const select = document.querySelector<HTMLButtonElement>('button.we-source-select');
    expect(select).not.toBeNull();
    select!.click();
    await nextTick();
    const options = [...document.querySelectorAll<HTMLButtonElement>('.ui-select__option')];
    expect(options).toHaveLength(2);
    const sourceLabel = select!.textContent;
    options[1]!.click();
    await nextTick();
    expect(manageHosts).toHaveBeenCalledOnce();
    expect(select!.textContent).toBe(sourceLabel);
  });

  it('does not preselect a host that failed to connect', async () => {
    const broken = sshHost('broken', { status: 'disconnected', connectError: 'Connection refused' });
    hostsStore().byId = { broken };
    mountDialog({ hosts: [broken], initialHostId: 'broken', manageHosts: vi.fn() });
    await nextTick();

    expect(document.querySelector('button.we-source-select')?.textContent).not.toContain('broken');
  });

  it('appends picked directories with dedupe and keeps a user-edited name', async () => {
    let round = 0;
    const pick = vi.fn(async () => {
      round += 1;
      return round === 1 ? ['/a/first', '/a/second'] : ['/a/second', '/a/third'];
    });
    mountDialog({ pick });
    await nextTick();

    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await nextTick();
    await nextTick();
    expect(dirRows()).toHaveLength(2);
    expect(nameInput().value).toBe('first');

    await setName('my workspace');
    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await nextTick();
    await nextTick();

    expect(dirRows()).toHaveLength(3);
    expect(nameInput().value).toBe('my workspace');
    const names = [...document.querySelectorAll('.we-dir-name')];
    expect(names.map((el) => el.textContent)).toEqual(['first', 'second', 'third']);
    expect(names.every((el) => el.parentElement?.classList.contains('ui-tip') && !el.hasAttribute('title'))).toBe(true);
    expect(document.querySelector('.we-dir-path')).toBeNull();
  });

  it('shows the full directory path in a tooltip', async () => {
    mountDialog({ initialDirs: ['/a/first'] });
    await nextTick();
    const name = document.querySelector<HTMLElement>('.we-dir-name')!;
    vi.useFakeTimers();
    try {
      document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      name.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
      vi.advanceTimersByTime(200);
    } finally {
      vi.useRealTimers();
    }
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await nextTick();
    }
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('/a/first');
  });

  it('shows the full directory path when the directory name receives keyboard focus', async () => {
    mountDialog({ initialDirs: ['/a/first'] });
    await nextTick();
    const name = document.querySelector<HTMLElement>('.we-dir-name')!;
    expect(name.tabIndex).toBe(0);
    expect(name.getAttribute('aria-label')).toBe('/a/first');
    vi.useFakeTimers();
    try {
      name.focus();
      vi.advanceTimersByTime(200);
    } finally {
      vi.useRealTimers();
    }
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await nextTick();
    }
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('/a/first');
  });

  it('promotes the next directory to primary after removing the first one', async () => {
    mountDialog({ initialDirs: ['/a/first', '/a/second'] });
    await nextTick();
    expect(nameInput().value).toBe('first');

    const firstRemove = dirRows()[0]!.querySelector<HTMLButtonElement>('.we-dir-rm');
    expect(firstRemove).not.toBeNull();
    firstRemove!.click();
    await nextTick();

    expect(dirRows()).toHaveLength(1);
    expect(primaryRow()?.textContent).toContain('second');
    expect(nameInput().value).toBe('second');
  });

  it('warns when the primary directory is a subfolder of a git repository', async () => {
    const enclosingRepoRoot = vi.fn(async (dir: string) => (dir === '/code/repo/app' ? '/code/repo' : null));
    mountDialog({ initialDirs: ['/code/repo/app', '/code/other'], enclosingRepoRoot });
    await vi.waitFor(() => expect(primaryRow()?.querySelector('[data-dir-warning="subfolder"]')).not.toBeNull());

    expect(primaryRow()?.querySelector('[data-dir-warning="subfolder"]')?.textContent).toContain(
      'Subfolder of the Git repository repo',
    );
    expect(dirRows()[1]?.querySelector('[data-dir-warning]')).toBeNull();

    dirRows()[1]!.querySelector<HTMLButtonElement>('.we-dir-primary')!.click();
    await vi.waitFor(() => expect(enclosingRepoRoot).toHaveBeenCalledWith('/code/other'));
    await nextTick();
    expect(document.querySelector('[data-dir-warning]')).toBeNull();
  });

  it('disables submit while the name is blank', async () => {
    const { submit } = mountDialog({ initialDirs: ['/a/first'] });
    await nextTick();
    expect(submitButton().disabled).toBe(false);

    await setName('   ');
    expect(submitButton().disabled).toBe(true);
    submitButton().click();
    await nextTick();
    expect(submit).not.toHaveBeenCalled();
  });

  it('submits the trimmed name and the ordered directory list', async () => {
    const { submit } = mountDialog({ initialDirs: ['/a/first', '/a/second'] });
    await nextTick();
    await setName('  my workspace  ');
    submitButton().click();
    await nextTick();
    expect(submit).toHaveBeenCalledWith({
      name: 'my workspace',
      dirs: ['/a/first', '/a/second'],
      projectConfigDirs: [],
    });
  });
});

describe('WorkspaceEditDialog edit mode', () => {
  it('allows adding and reordering directories for a project that lives on an SSH host', async () => {
    const pickRemote = vi.fn(async () => ['/home/dev/extra']);
    const { submit } = mountDialog({
      mode: 'edit',
      initialName: 'demo',
      initialDirs: ['/home/dev/demo'],
      initialHostId: 'dev',
      hosts: [sshHost('dev', { name: 'Dev box' })],
      pickRemote,
    });
    await nextTick();
    expect(dirRows()).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(2));
    expect(pickRemote).toHaveBeenCalledExactlyOnceWith('dev', '/home/dev/demo');

    dirRows()[1]!.querySelector<HTMLButtonElement>('.we-dir-primary')!.click();
    await nextTick();
    expect(document.activeElement).toBe(dirRows()[1]!.querySelector('.we-dir-primary'));
    expect(document.querySelector('.we-primary-status')).not.toBeNull();
    submitButton().click();
    await nextTick();
    expect(submit).toHaveBeenCalledWith({
      name: 'demo',
      dirs: ['/home/dev/extra', '/home/dev/demo'],
      hostId: 'dev',
      projectConfigDirs: [],
    });
  });

  it('keeps the primary directory non-removable and allows removing additional ones', async () => {
    mountDialog({
      mode: 'edit',
      initialName: 'my workspace',
      initialDirs: ['/a/root', '/a/extra'],
    });
    await nextTick();

    const rows = dirRows();
    expect(rows).toHaveLength(2);
    expect(nameInput().value).toBe('my workspace');
    expect(rows[0]!.querySelector('.we-dir-badge')).not.toBeNull();
    expect(rows[0]!.querySelector('.ui-badge--outlined')).not.toBeNull();
    expect(rows[0]!.querySelector('button.we-dir-rm')).toBeNull();
    expect(rows[1]!.querySelector<HTMLButtonElement>('.we-dir-rm')!.disabled).toBe(false);
  });

  it('submits the full directory list with the primary kept first', async () => {
    const { submit } = mountDialog({
      mode: 'edit',
      initialName: 'my workspace',
      initialDirs: ['/a/root', '/a/extra'],
    });
    await nextTick();

    dirRows()[1]!.querySelector<HTMLButtonElement>('.we-dir-rm')!.click();
    await nextTick();
    submitButton().click();
    await nextTick();
    expect(submit).toHaveBeenCalledWith({
      name: 'my workspace',
      dirs: ['/a/root'],
      projectConfigDirs: [],
    });
  });

  it('offers no way to replace an immutable primary while the name and other directories stay editable', async () => {
    const { submit } = mountDialog({
      mode: 'edit',
      initialName: 'repo',
      initialDirs: ['/a/repo', '/a/extra'],
      pick: async () => ['/a/more'],
      primaryImmutable: true,
    });
    await nextTick();

    expect(primaryRow()?.textContent).toContain('repo');
    expect(document.querySelector('.we-dir-primary')).toBeNull();
    expect(dirRows()[0]!.querySelector('button.we-dir-rm')).toBeNull();

    await setName('renamed');
    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(3));
    expect(document.querySelector('.we-dir-primary')).toBeNull();
    dirRows()[1]!.querySelector<HTMLButtonElement>('.we-dir-rm')!.click();
    await nextTick();
    submitButton().click();
    await nextTick();
    expect(submit).toHaveBeenCalledWith({
      name: 'renamed',
      dirs: ['/a/repo', '/a/more'],
      projectConfigDirs: [],
    });
  });
});

describe('WorkspaceEditDialog shared behavior', () => {
  it('emits cancel from the footer button', async () => {
    const { cancel } = mountDialog({ initialDirs: ['/a/first'] });
    await nextTick();
    document.querySelector<HTMLButtonElement>('.ui-dialog__foot .ui-button--secondary')!.click();
    await nextTick();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('disables submit while busy', async () => {
    const { submit } = mountDialog({ initialDirs: ['/a/first'], busy: true });
    await nextTick();
    expect(submitButton().disabled).toBe(true);
    submitButton().click();
    await nextTick();
    expect(submit).not.toHaveBeenCalled();
  });

  it('locks directory edits until project config import finishes', async () => {
    let finishImport!: (dirs: string[]) => void;
    const { submit } = mountDialog({
      initialDirs: ['/a/root', '/a/second'],
      importProjectConfig: () => new Promise<string[]>((resolve) => {
        finishImport = resolve;
      }),
    });
    await nextTick();
    document.querySelector<HTMLButtonElement>('.we-dirs-actions .ui-button')!.click();
    await nextTick();

    const addButton = document.querySelector<HTMLButtonElement>('.we-add-directory')!;
    const remove = dirRows()[0]!.querySelector<HTMLButtonElement>('.we-dir-rm')!;
    const promote = dirRows()[1]!.querySelector<HTMLButtonElement>('.we-dir-primary')!;
    expect(addButton.disabled).toBe(true);
    expect(remove.disabled).toBe(true);
    expect(promote.disabled).toBe(true);
    remove.click();
    promote.click();
    addButton.click();
    await nextTick();
    expect(dirRows()).toHaveLength(2);
    expect(primaryRow()?.textContent).toContain('root');

    finishImport(['/a/extra']);
    await vi.waitFor(() => expect(dirRows()).toHaveLength(3));
    submitButton().click();
    expect(submit).toHaveBeenCalledWith({
      name: 'root',
      dirs: ['/a/root', '/a/second', '/a/extra'],
      projectConfigDirs: ['/a/extra'],
    });
  });

  it('treats a picked directory as listed when it differs only in separators, letter case or a trailing slash', async () => {
    const pick = vi.fn(async () => ['C:\\repo\\extra', 'c:\\repo\\EXTRA\\', 'C:\\repo\\new']);
    const { submit } = mountDialog({ mode: 'edit', initialName: 'repo', initialDirs: ['C:/repo', 'C:/repo/extra'], pick });
    await nextTick();

    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await vi.waitFor(() => expect(pick).toHaveBeenCalledOnce());
    await nextTick();
    expect(dirRows()).toHaveLength(3);
    submitButton().click();
    expect(submit).toHaveBeenCalledWith({
      name: 'repo',
      dirs: ['C:/repo', 'C:/repo/extra', 'C:\\repo\\new'],
      projectConfigDirs: [],
    });
  });

  it('imports only the project config directories that are not listed under another separator form', async () => {
    const { submit } = mountDialog({
      initialDirs: ['C:/repo', 'C:/repo/shared'],
      importProjectConfig: async () => ['C:\\repo\\shared', 'C:\\repo\\docs'],
    });
    await nextTick();

    document.querySelector<HTMLButtonElement>('.we-dirs-actions .ui-button')!.click();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(3));
    submitButton().click();
    expect(submit).toHaveBeenCalledWith({
      name: 'repo',
      dirs: ['C:/repo', 'C:/repo/shared', 'C:\\repo\\docs'],
      projectConfigDirs: ['C:\\repo\\docs'],
    });
  });
});


describe('WorkspaceEditDialog remote directories', () => {
  it('appends multiple remote directories with dedupe', async () => {
    const pickRemote = vi.fn()
      .mockResolvedValueOnce(['/srv/one', '/srv/two'])
      .mockResolvedValueOnce(['/srv/two', '/srv/three']);
    const { submit } = mountDialog({
      initialHostId: 'devbox',
      hosts: [sshHost('devbox')],
      pickRemote,
    });
    await nextTick();

    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(2));
    const addMore = document.querySelector<HTMLButtonElement>('.we-dirs-actions .we-add-directory')!;
    addMore.click();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(3));
    expect(pickRemote.mock.calls).toEqual([
      ['devbox', ''],
      ['devbox', '/srv/one'],
    ]);

    submitButton().click();
    expect(submit).toHaveBeenCalledWith({
      name: 'one',
      dirs: ['/srv/one', '/srv/two', '/srv/three'],
      hostId: 'devbox',
      projectConfigDirs: [],
    });
  });

  it('clears added directories when switching hosts', async () => {
    mountDialog({
      initialDirs: ['/a/first', '/a/second'],
      hosts: [sshHost('devbox')],
      pickRemote: vi.fn(),
    });
    await nextTick();
    expect(dirRows()).toHaveLength(2);
    expect(nameInput().value).toBe('first');

    document.querySelector<HTMLButtonElement>('button.we-source-select')!.click();
    await nextTick();
    document.querySelectorAll<HTMLButtonElement>('.ui-select__option')[1]!.click();
    await nextTick();

    expect(dirRows()).toHaveLength(0);
    expect(nameInput().value).toBe('');
    expect(document.querySelector('.we-drop')?.textContent).toContain('devbox');
  });

  it('keeps local directories on this computer once they are added', async () => {
    const pick = vi.fn(async () => ['/a/root']);
    const pickRemote = vi.fn();
    mountDialog({
      initialDirs: ['/a/first'],
      hosts: [sshHost('devbox')],
      pick,
      pickRemote,
    });
    await nextTick();

    expect(document.querySelector('button.we-source-select')?.textContent).not.toContain('devbox');
    document.querySelector<HTMLButtonElement>('.we-dirs-actions .we-add-directory')!.click();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(2));
    expect(pick).toHaveBeenCalledOnce();
    expect(pickRemote).not.toHaveBeenCalled();
  });

  it('imports remote project config and blocks submit while importing or disconnected', async () => {
    let finishImport!: (dirs: string[]) => void;
    const importProjectConfig = vi.fn(() => new Promise<string[]>((resolve) => { finishImport = resolve; }));
    const devbox = ref(sshHost('devbox', { status: 'ready' }));
    const { submit } = mountDialog({
      mode: 'edit',
      initialName: 'app',
      initialDirs: ['/srv/app'],
      initialHostId: 'devbox',
      get hosts() { return [devbox.value]; },
      importProjectConfig,
    });
    await nextTick();

    const importButton = [...document.querySelectorAll<HTMLButtonElement>('.we-dirs-actions button')]
      .find((button) => button.textContent?.includes('Import config'))!;
    importButton.click();
    await nextTick();
    expect(submitButton().disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('.we-add-directory')!.disabled).toBe(true);
    submitButton().click();
    expect(submit).not.toHaveBeenCalled();

    finishImport(['/srv/shared']);
    await vi.waitFor(() => expect(dirRows()).toHaveLength(2));
    expect(importProjectConfig).toHaveBeenCalledExactlyOnceWith('/srv/app', 'devbox');
    devbox.value = sshHost('devbox', { status: 'disconnected', connectError: 'Connection reset' });
    await nextTick();
    expect(submitButton().disabled).toBe(true);
    submitButton().click();
    expect(submit).not.toHaveBeenCalled();
  });

  it('shows an inline error when the directory picker fails', async () => {
    mountDialog({ pick: async () => { throw new Error('cancelled'); } });
    await nextTick();

    document.querySelector<HTMLButtonElement>('.we-add-directory')!.click();
    await vi.waitFor(() => expect(document.querySelector('.we-pick-error')).not.toBeNull());
  });

  it.each([
    ['nothing new', async () => ['/a/second'], 'No importable directories in this project local.toml'],
    ['an unreadable config', async (): Promise<undefined> => undefined, 'Failed to read the project config'],
    ['a lost connection', async (): Promise<never> => { throw new Error('offline'); }, 'Failed to read the project config'],
  ] as const)('explains an import that brought %s and keeps the directories', async (_case, importProjectConfig, text) => {
    const { submit } = mountDialog({ initialDirs: ['/a/root', '/a/second'], importProjectConfig: importProjectConfig as never });
    await nextTick();
    getByRole(document.body, 'button', { name: 'Import config from primary directory' }).click();

    await vi.waitFor(() => expect(getByText(document.body, text)).toBeTruthy());
    submitButton().click();
    expect(submit.mock.calls).toEqual([[{ name: 'root', dirs: ['/a/root', '/a/second'], projectConfigDirs: [] }]]);
  });

  it('submits with Enter in the name field but not while an input method is composing', async () => {
    const { submit, cancel } = mountDialog({ initialDirs: ['/a/root'] });
    await setName('My project');
    nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
    await nextTick();
    expect(submit).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(nameInput().value).toBe('My project');

    nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![0]).toMatchObject({ name: 'My project', dirs: ['/a/root'] });
    nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
