import { execFileSync } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// @vitest-environment jsdom
import { ONE_PIXEL_PNG_BASE64 } from '@moonshot-ai/testkit/fixtures';
import { bash, held, httpError, read, say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { setLocale } from '../../../src/renderer/locale';
import {
  APP_MODEL,
  click,
  conversation,
  eventually,
  messageField,
  pasteFile,
  press,
  screen,
  sendMessage,
  settle,
  sidebar,
  signIn,
  signOut,
  typeMessage,
  useApp,
  within,
} from './support/app';
import { inChinese, label, starts } from './support/labels';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 180_000 });

function picture(name: string): File {
  return new File([Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64')], name, { type: 'image/png' });
}

function said(text: string): HTMLElement {
  const [item] = conversation()
    .queryAllByRole('listitem')
    .filter((entry) => (entry.textContent ?? '').includes(text));
  if (item === undefined) throw new Error(`The conversation does not show ${JSON.stringify(text)}`);
  return item;
}

function picturesIn(request: ModelRequest | undefined): number {
  return (request?.view.messages ?? [])
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.parts.filter((part) => part.type === 'image')).length;
}

async function answered(text: string): Promise<void> {
  await eventually(() => {
    said(text);
    if (conversation().queryByRole('button', { name: label.interrupt }) !== null)
      throw new Error('The turn is still running');
  });
}

async function newSession(): Promise<void> {
  await press(() => screen.getByRole('button', { name: label.newSession }));
  await eventually(() => screen.getByRole('button', { name: label.environmentLocal }));
}

function git(folder: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd: folder,
    stdio: 'ignore',
  });
}

const running = useApp({
  ready: () => said('An earlier answer'),
  kimiAccount: {
    models: [
      { id: 'kimi-first', display_name: 'Kimi first' },
      { id: 'kimi-second', display_name: 'Kimi second' },
    ],
  },
  before: async (kap, model, { home, kimi }) => {
    git(home.workspace, 'init', '-q');
    await writeFile(join(home.workspace, 'tide.txt'), 'low\n');
    git(home.workspace, 'add', '.');
    git(home.workspace, 'commit', '-q', '-m', 'first');
    await writeFile(join(home.workspace, 'tide.txt'), 'high\n');
    kimi.clientConfig('model_switch_confirm', {
      enable: true,
      rules: [{ from: '*', to: '*', session_type: 'all' }],
    });
    for (const [question, answer] of [
      ['An older question', 'An older answer'],
      ['An earlier question', 'An earlier answer'],
    ] as const) {
      model.script(say(answer));
      const session = await kap.createSession();
      await kap.prompt(session.id, question);
      await kap.waitIdle(session.id);
    }
  },
});

async function openFromSidebar(title: string): Promise<void> {
  await press(() =>
    eventually(async () => {
      const row = sidebar().queryByText(title);
      if (row !== null) return row;
      await click(sidebar().getByRole('button', { name: label.showMore }));
      return sidebar().getByText(title);
    }),
  );
}

function rowOf(text: string): HTMLElement {
  let row: HTMLElement | null = sidebar().getByText(text);
  while (row !== null && within(row).queryAllByRole('button').length === 0) row = row.parentElement;
  if (row === null)
    throw new Error(`The sidebar has no row with buttons around ${JSON.stringify(text)}`);
  return row;
}

function pressShortcut(key: string): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }),
  );
}

async function openSettings(): Promise<HTMLElement> {
  await press(() => sidebar().getByRole('button', { name: label.settings }));
  return eventually(() => screen.getByRole('dialog', { name: label.settings }));
}

async function closeSettings(): Promise<void> {
  await press(() => screen.getByRole('button', { name: label.closeSettings }));
  await eventually(() => expect(screen.queryByRole('dialog', { name: label.settings })).toBeNull());
}

async function createProject(...folders: string[]): Promise<string[]> {
  const paths = folders.map((folder) => join(running().home.home, folder));
  for (const path of paths) await mkdir(path);
  await press(() => screen.getByRole('button', { name: label.newProject }));
  const dialog = await eventually(() =>
    screen.getByRole('dialog', { name: label.newProjectDialog }),
  );
  await press(() => within(dialog).getByRole('button', { name: label.pickFolders }));
  const picker = await eventually(() => screen.getByRole('dialog', { name: label.addProject }));
  for (const folder of folders)
    await press(() => within(picker).getByRole('checkbox', { name: folder }));
  await press(() =>
    within(picker).getByRole('button', {
      name: label.addFolders(folders.length),
    }),
  );
  await press(() => within(dialog).getByRole('button', { name: label.createProject }));
  await eventually(() => {
    expect(screen.queryByRole('dialog', { name: label.newProjectDialog })).toBeNull();
    sidebar().getByText(folders[0]!);
    conversation().getByRole('button', { name: folders[0]! });
  });
  return paths;
}

describe('a returning user with one project', () => {
  it('sees the last conversation once the welcome wizard is gone', async () => {
    await eventually(() => {
      said('An earlier question');
      said('An earlier answer');
      sidebar().getByText('An older question');
    });
    expect(screen.queryByRole('button', { name: label.skip })).toBeNull();
  });

  it('sends a follow-up in an earlier conversation and reads the answer', async () => {
    await openFromSidebar('An older question');
    await answered('An older answer');
    running().model.script(say('The follow-up answer'));
    await sendMessage('A follow-up question');
    await answered('The follow-up answer');
    expect(running().model.requests('main').at(-1)!.userTextsSinceReply).toEqual([
      'A follow-up question',
    ]);
    expect(messageField().textContent).toBe('');
  });

  it('starts a new conversation from the sidebar, and the first message names it in the list', async () => {
    await newSession();
    running().model.script(say('The first answer of the new conversation'));
    await sendMessage('Plan the harbour trip');
    await answered('The first answer of the new conversation');
    expect(running().model.requests('main').at(-1)!.userTextsSinceReply).toEqual([
      'Plan the harbour trip',
    ]);
    await eventually(() => sidebar().getByText('Plan the harbour trip'));
  });

  it('opens Settings from the sidebar and closes it again', async () => {
    await press(() => screen.getByRole('button', { name: label.settings }));
    const dialog = await eventually(() => screen.getByRole('dialog', { name: label.settings }));
    expect(dialog.textContent).toContain('Appearance');
    await press(() => screen.getByRole('button', { name: label.closeSettings }));
    await eventually(() =>
      expect(screen.queryByRole('dialog', { name: label.settings })).toBeNull(),
    );
  });

  it('sends a pasted picture with the message', async () => {
    await newSession();
    pasteFile(picture('harbour.png'));
    await eventually(() =>
      expect(screen.getByRole('button', { name: 'harbour.png' }).getAttribute('aria-busy')).toBe(
        'false',
      ),
    );
    running().model.script(say('A red dot'));
    await sendMessage('What is in this picture?');
    await answered('A red dot');
    expect(picturesIn(running().model.requests('main').at(-1))).toBe(1);
  });

  it('continues after the model failed', async () => {
    await newSession();
    running().model.script(httpError(400), say('Recovered'));
    await sendMessage('Try this');
    await press(() => screen.getByRole('button', { name: starts(label.continueTurn) }));
    await answered('Recovered');
    expect(conversation().queryByRole('button', { name: starts(label.continueTurn) })).toBeNull();
  });

  it('puts a sent message back in the message field with its picture when the user takes it back', async () => {
    await newSession();
    pasteFile(picture('quay.png'));
    await eventually(() =>
      expect(screen.getByRole('button', { name: 'quay.png' }).getAttribute('aria-busy')).toBe(
        'false',
      ),
    );
    running().model.script(say('A quay'));
    await sendMessage('Describe the quay');
    await answered('A quay');
    await press(() =>
      within(said('Describe the quay')).getByRole('button', { name: label.undoMessage }),
    );
    await press(async () =>
      within(await eventually(() => screen.getByRole('dialog', { name: label.undo }))).getByRole(
        'button',
        { name: label.confirm },
      ),
    );
    await eventually(() => expect(messageField().textContent).toBe('Describe the quay'));
    await eventually(() => {
      within(conversation().getByRole('list', { name: label.mediaRail })).getByRole('button', {
        name: 'quay.png',
      });
      expect(
        conversation()
          .queryAllByRole('listitem')
          .filter((entry) => (entry.textContent ?? '').includes('A quay')),
      ).toEqual([]);
    });
  });

  it('asks a side question with a picture without adding it to the conversation', async () => {
    await newSession();
    running().model.script(say('Main answer'));
    await sendMessage('Main question');
    await answered('Main answer');
    pasteFile(picture('side.png'));
    await eventually(() =>
      expect(screen.getByRole('button', { name: 'side.png' }).getAttribute('aria-busy')).toBe(
        'false',
      ),
    );
    running().model.lane('subagent').script(say('Side answer'));
    await sendMessage('/btw What is on this picture?');
    const [side] = await eventually(() => {
      expect(running().model.requests('subagent')).toHaveLength(1);
      return running().model.requests('subagent');
    });
    expect(side!.userTextsSinceReply.join('\n')).toContain('What is on this picture?');
    expect(picturesIn(side)).toBe(1);
    await eventually(() =>
      within(screen.getByRole('complementary', { name: label.detailPanel })).getByText(
        'Side answer',
      ),
    );
    expect(
      conversation()
        .queryAllByRole('listitem')
        .some((entry) => (entry.textContent ?? '').includes('Side answer')),
    ).toBe(false);
    await press(() => screen.getAllByRole('button', { name: label.closeRightPanel })[0]!);
  });

  it('hands the note typed after /compact to the summary', async () => {
    await newSession();
    running().model.script(say('We agreed on parser.ts'));
    await sendMessage('Agree on the file names');
    await answered('We agreed on parser.ts');
    running().model.lane('compaction').script(say('They agreed on parser.ts'));
    await sendMessage('/compact Keep every file name');
    await eventually(() => expect(running().model.requests('compaction')).toHaveLength(1));
    expect(
      running()
        .model.requests('compaction')[0]!
        .texts('user')
        .some((text) => text.includes('Keep every file name')),
    ).toBe(true);
  });

  it('opens another conversation when its row in the sidebar is clicked', async () => {
    await openFromSidebar('An older question');
    await answered('An older answer');
    await openFromSidebar('An earlier question');
    await answered('An earlier answer');
    expect(
      conversation()
        .queryAllByRole('listitem')
        .some((entry) => (entry.textContent ?? '').includes('An older answer')),
    ).toBe(false);
  });

  it('opens the sign-in dialog from the sidebar, and again after closing it', async () => {
    for (const _round of [1, 2]) {
      await press(() => screen.getByRole('button', { name: label.notSignedIn }));
      await press(() => screen.getByRole('menuitem', { name: label.signIn }));
      const dialog = await eventually(() =>
        screen.getByRole('dialog', { name: label.signInDialog }),
      );
      within(dialog).getByRole('button', { name: new RegExp(label.signInWithAccount('kimi.com')) });
      await press(() => within(dialog).getByRole('button', { name: label.close }));
      await eventually(() =>
        expect(screen.queryByRole('dialog', { name: label.signInDialog })).toBeNull(),
      );
    }
  });

  it('creates a project from two folders and keeps both', async () => {
    const [first, second] = await createProject('atlas', 'atlas-docs');
    await press(() => sidebar().getAllByRole('button', { name: label.options })[0]!);
    await press(() => screen.getByRole('menuitem', { name: label.editProject }));
    const edit = await eventually(() => screen.getByRole('dialog', { name: label.editProject }));
    await eventually(() => {
      within(edit).getByLabel(first!);
      within(edit).getByLabel(second!);
    });
    await press(() => within(edit).getByRole('button', { name: label.saveProject }));
    await eventually(() =>
      expect(screen.queryByRole('dialog', { name: label.editProject })).toBeNull(),
    );
    await press(() => sidebar().getAllByRole('button', { name: label.options })[0]!);
    await press(() => screen.getByRole('menuitem', { name: label.editProject }));
    const again = await eventually(() => screen.getByRole('dialog', { name: label.editProject }));
    await eventually(() => {
      within(again).getByLabel(first!);
      within(again).getByLabel(second!);
    });
    await press(() => within(again).getByRole('button', { name: label.cancel }));
  });

  it('starts a new conversation in the project picked above the message field', async () => {
    await createProject('harbour');
    await newSession();
    await press(() => conversation().getByRole('button', { name: 'harbour' }));
    await press(() => screen.getByRole('option', { name: /^workspace / }));
    await eventually(() => conversation().getByRole('button', { name: 'workspace' }));
    running().model.script(say('In the workspace'));
    await sendMessage('Where am I?');
    await answered('In the workspace');
    expect(running().model.requests('main').at(-1)!.rawBody).toContain(
      JSON.stringify(running().home.workspace).slice(1, -1),
    );
  });

  it('pauses the goal with /goal pause and keeps it', async () => {
    await newSession();
    running().model.script(say('Drafted the changelog.'), held('polishing', say('Never shown.')));
    await sendMessage('/goal Write the changelog');
    await running().model.hold('polishing').reached();
    await sendMessage('/goal pause');
    await eventually(() => conversation().getByRole('button', { name: label.goalPaused }));
    running().model.hold('polishing').release();
    await eventually(() =>
      expect(conversation().queryByRole('button', { name: label.interrupt })).toBeNull(),
    );
    conversation().getByRole('button', { name: label.goalPaused });
    expect(
      running()
        .model.requests('main')
        .flatMap((request) => request.texts('user'))
        .filter((text) => text.startsWith('/goal')),
    ).toEqual([]);
  });

  it('steers a queued message into the running turn instead of sending it after the turn', async () => {
    await newSession();
    const before = running().model.requests('main').length;
    const started = join(running().home.home, 'build-started.txt');
    const gate = join(running().home.home, 'build-gate.txt');
    const inShell = (path: string): string => `'${path.replaceAll('\\', '/')}'`;
    running().model.script(
      bash(
        `touch ${inShell(started)}; while [ ! -f ${inShell(gate)} ]; do sleep 0.1; done; printf 'buil%s' t`,
      ),
      say('Built with the release profile'),
    );
    await sendMessage('Run the build');
    await eventually(() => access(started));
    await eventually(() => {
      conversation().getAllByRole('status', { name: label.commandRunning });
      conversation().getByRole('button', { name: label.interrupt });
    });
    await typeMessage('Use the release profile');
    messageField().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await press(() => {
      const steer = conversation().getByRole('button', {
        name: label.steerQueued,
      }) as HTMLButtonElement;
      expect(steer.disabled).toBe(false);
      return steer;
    });
    await eventually(() => {
      within(said('Use the release profile')).getByRole('status', { name: label.steerReceived });
      expect(conversation().queryByRole('button', { name: label.steerQueued })).toBeNull();
    });
    expect(running().model.requests('main').slice(before)).toHaveLength(1);
    await writeFile(gate, '');
    await answered('Built with the release profile');
    const requests = running().model.requests('main').slice(before);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.texts('tool').join('\n')).toContain('built');
    expect(requests[1]!.userTextsSinceReply).toEqual(['Use the release profile']);
  });

  it('adds a comment on selected text to the message field', async () => {
    await newSession();
    running().model.script(say('The lighthouse stands north of the quay'));
    await sendMessage('Where is the lighthouse?');
    await answered('The lighthouse stands north of the quay');
    const reply = said('The lighthouse stands north of the quay');
    const target = within(reply).getByText('The lighthouse stands north of the quay');
    window.getSelection()!.selectAllChildren(target);
    document.dispatchEvent(new Event('selectionchange'));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await press(() => screen.getByRole('menuitem', { name: label.comment }));
    const comment = within(
      await eventually(() => screen.getByRole('dialog', { name: label.comment })),
    );
    const note = comment.getByRole('textbox', {
      name: label.commentPlaceholder,
    }) as HTMLTextAreaElement;
    note.value = 'Is north right?';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await press(() => comment.getByRole('button', { name: starts(label.addToChat) }));
    await eventually(() => {
      const [pill, ...others] = within(messageField()).queryAllByLabel((label) =>
        label.includes('The lighthouse stands north of the quay'),
      );
      expect(others).toEqual([]);
      expect(pill?.getAttribute('aria-label')).toContain('Is north right?');
    });
  });

  it('collapses and expands the sidebar with the shortcut and with its buttons', async () => {
    const expand = () => screen.queryByRole('button', { name: label.expandSidebar });
    pressShortcut('b');
    await eventually(() => screen.getByRole('button', { name: label.expandSidebar }));
    pressShortcut('b');
    await eventually(() => expect(expand()).toBeNull());
    await press(() => screen.getByRole('button', { name: label.collapseSidebar }));
    await press(() => screen.getByRole('button', { name: label.expandSidebar }));
    await eventually(() => expect(expand()).toBeNull());
  });

  it('opens and closes Settings with the keyboard shortcut', async () => {
    pressShortcut(',');
    await eventually(() => screen.getByRole('dialog', { name: label.settings }));
    pressShortcut(',');
    await eventually(() =>
      expect(screen.queryByRole('dialog', { name: label.settings })).toBeNull(),
    );
  });

  it('switches the theme and the font size in Settings and shows the choice when Settings opens again', async () => {
    const settings = await openSettings();
    await press(() => within(settings).getByRole('tab', { name: label.themeDark }));
    await press(() => within(settings).getByRole('tab', { name: label.fontLarge }));
    expect(document.documentElement.dataset['colorScheme']).toBe('dark');
    expect(document.documentElement.dataset['fontScale']).toBe('large');
    await closeSettings();
    const again = await openSettings();
    expect(
      within(again).getByRole('tab', { name: label.themeDark }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      within(again).getByRole('tab', { name: label.fontLarge }).getAttribute('aria-selected'),
    ).toBe('true');
    await press(() => within(again).getByRole('tab', { name: label.themeLight }));
    await press(() => within(again).getByRole('tab', { name: label.fontNormal }));
    expect(document.documentElement.dataset['colorScheme']).toBe('light');
    expect(document.documentElement.dataset['fontScale']).toBe('medium');
    await closeSettings();
  });

  it('changes the open app to Chinese in Settings, and back to English', async () => {
    onTestFinished(() => setLocale('en'));
    const settings = await openSettings();
    await press(() => within(settings).getByRole('tab', { name: '简体中文' }));
    await eventually(() => screen.getByRole('dialog', { name: inChinese('settings.title') }));
    screen.getByRole('button', { name: inChinese('sidebar.newChat') });
    expect(screen.queryByRole('button', { name: label.newSession })).toBeNull();
    await press(() => within(settings).getByRole('tab', { name: 'English' }));
    await eventually(() => screen.getByRole('dialog', { name: label.settings }));
    sidebar();
    await closeSettings();
  });

  it('shows the work of a finished turn the way the user picks in Settings', async () => {
    const flip = async (name: string) => {
      const settings = await openSettings();
      await press(() => within(settings).getByRole('tab', { name: label.agentTab }));
      await press(() => within(settings).getByRole('switch', { name }));
      await closeSettings();
    };
    // A row that is folding away stays in the page, inert, until its animation ends.
    const files = () =>
      conversation()
        .queryAllByRole('button', { name: 'tide.txt' })
        .filter((row) => row.closest('[inert]:not([inert="false"])') === null);
    const summary = () => conversation().queryByRole('button', { name: /Read 2 files/ });
    const folded = () => conversation().queryByRole('button', { name: /^(Work details|Worked )/ });

    running().model.script(read('tide.txt'), read('tide.txt'), say('The tide is high.'));
    await newSession();
    await sendMessage('Read the tide twice');
    await answered('The tide is high.');
    await eventually(() => expect(summary()).not.toBeNull());
    expect(files()).toHaveLength(0);

    await flip(label.toolCallSummary);
    await eventually(() => expect(files()).toHaveLength(2));
    expect(summary()).toBeNull();

    await flip(label.autoFold);
    await eventually(() => expect(folded()).not.toBeNull());
    expect(files()).toHaveLength(0);
    said('The tide is high.');

    await flip(label.autoFold);
    await flip(label.toolCallSummary);
    await eventually(() => expect(summary()).not.toBeNull());
    expect(folded()).toBeNull();
  });

  it('goes from the account page of Settings to the sign-in dialog', async () => {
    const settings = await openSettings();
    await press(() => within(settings).getByRole('tab', { name: label.account }));
    await press(() => within(settings).getByRole('button', { name: label.signIn }));
    const dialog = await eventually(() => screen.getByRole('dialog', { name: label.signInDialog }));
    expect(screen.queryByRole('dialog', { name: label.settings })).toBeNull();
    await press(() => within(dialog).getByRole('button', { name: label.close }));
    await eventually(() =>
      expect(screen.queryByRole('dialog', { name: label.signInDialog })).toBeNull(),
    );
  });

  it('goes from Settings to the extensions page and back to a conversation', async () => {
    const settings = await openSettings();
    await press(() => within(settings).getByRole('button', { name: label.openExtensions }));
    await eventually(() =>
      expect(screen.queryByRole('dialog', { name: label.settings })).toBeNull(),
    );
    await eventually(() =>
      expect(screen.queryAllByRole('combobox', { name: label.messageInput })).toEqual([]),
    );
    await newSession();
    messageField();
  });

  it('removes a project after asking, and keeps it when the user cancels', async () => {
    await createProject('quay');
    for (const answer of [label.cancel, label.remove]) {
      await press(() => within(rowOf('quay')).getByRole('button', { name: label.options }));
      await press(() => screen.getByRole('menuitem', { name: label.removeProject }));
      await press(async () =>
        within(
          await eventually(() => screen.getByRole('dialog', { name: label.removeProject })),
        ).getByRole('button', { name: answer }),
      );
      await eventually(() =>
        expect(screen.queryByRole('dialog', { name: label.removeProject })).toBeNull(),
      );
      if (answer === label.cancel) sidebar().getByText('quay');
    }
    await eventually(() => expect(sidebar().queryByText('quay')).toBeNull());
  });

  it("starts a conversation in a project from that project's row", async () => {
    await createProject('wharf');
    await openFromSidebar('An earlier question');
    await answered('An earlier answer');
    await press(() =>
      within(rowOf('wharf')).getByRole('button', { name: label.newSessionInProject }),
    );
    await eventually(() => conversation().getByRole('button', { name: 'wharf' }));
    running().model.script(say('On the wharf'));
    await sendMessage('Where is this?');
    await answered('On the wharf');
    expect(running().model.requests('main').at(-1)!.rawBody).toContain('wharf');
  });

  it('opens and closes the panel on the right with the button in the corner', async () => {
    await newSession();
    const toggle = (): HTMLElement => {
      const [button, ...others] = screen
        .getAllByRole('button', {
          name: new RegExp(`^(${label.openRightPanel}|${label.closeRightPanel})$`),
        })
        .filter((entry) => entry.hasAttribute('aria-expanded'));
      if (button === undefined || others.length > 0)
        throw new Error('Expected one button that opens and closes the right panel');
      return button;
    };
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await press(() => toggle());
    await eventually(() => screen.getByRole('complementary', { name: label.detailPanel }));
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    await press(() => toggle());
    await eventually(() =>
      expect(screen.queryByRole('complementary', { name: label.detailPanel })).toBeNull(),
    );
  });

  it('starts a new conversation from the button that shows while the sidebar is collapsed', async () => {
    await openFromSidebar('An earlier question');
    await answered('An earlier answer');
    await press(() => screen.getByRole('button', { name: label.collapseSidebar }));
    await eventually(() => screen.getByRole('button', { name: label.expandSidebar }));
    try {
      const [outside, ...others] = screen
        .getAllByRole('button', { name: label.newSession })
        .filter((button) => button.closest('aside') === null);
      expect(others).toEqual([]);
      await press(() => outside!);
      await eventually(() => screen.getByRole('button', { name: label.environmentLocal }));
    } finally {
      await press(() => screen.getByRole('button', { name: label.expandSidebar }));
    }
  });

  it('pins the open conversation from its header menu', async () => {
    await newSession();
    running().model.script(say('Pinned it'));
    await sendMessage('Pin the tide chart');
    await answered('Pinned it');
    await press(() => conversation().getAllByRole('button', { name: label.options }).at(-1)!);
    await press(() => screen.getByRole('menuitem', { name: label.pinSession }));
    await eventually(() =>
      expect(
        within(rowOf('Pin the tide chart')).queryByRole('button', { name: label.unpin }),
        'The row of the pinned conversation has no Unpin button',
      ).not.toBeNull(),
    );
  });

  it('opens the file tree on the right from the session info', async () => {
    await openFromSidebar('An earlier question');
    await answered('An earlier answer');
    await press(() => conversation().getByRole('button', { name: label.showSessionInfo }));
    await press(async () =>
      within(
        await eventually(() => screen.getByRole('complementary', { name: label.sessionInfo })),
      ).getByRole('button', { name: label.filesTab }),
    );
    const panel = await eventually(() =>
      screen.getByRole('complementary', { name: label.detailPanel }),
    );
    expect(
      within(panel).queryByRole('tab', { name: label.filesTab }),
      'The panel on the right has no Files tab',
    ).not.toBeNull();
    await press(() => within(panel).getAllByRole('button', { name: label.closeRightPanel })[0]!);
  });

  it('opens the changed files from the session info, and returns to that tab after the panel was closed', async () => {
    await openFromSidebar('An earlier question');
    await answered('An earlier answer');
    const info = async (): Promise<ReturnType<typeof within>> => {
      const show = conversation().queryByRole('button', { name: label.showSessionInfo });
      if (show !== null) await press(() => show);
      return within(
        await eventually(() => screen.getByRole('complementary', { name: label.sessionInfo })),
      );
    };
    const panel = (): HTMLElement | null =>
      screen.queryByRole('complementary', { name: label.detailPanel });
    const closePanel = async (): Promise<void> => {
      await press(
        () => within(panel()!).getAllByRole('button', { name: label.closeRightPanel })[0]!,
      );
      await eventually(() => expect(panel()).toBeNull());
    };
    const summary = await info();
    await press(() => summary.getByRole('button', { name: new RegExp(`^${label.changes} \\+1`) }));
    await eventually(() => within(panel()!).getByRole('button', { name: 'tide.txt' }));
    await closePanel();
    const reopened = await info();
    await press(() => reopened.getByRole('button', { name: label.changesTab }));
    await eventually(() =>
      expect(
        within(panel()!).getByRole('tab', { name: label.changesTab }).getAttribute('aria-selected'),
      ).toBe('true'),
    );
    await closePanel();
  });

  it('asks before switching the model of a conversation, keeps the old model on Cancel and switches on Continue', async () => {
    const rulesAsked = (): number =>
      running()
        .kimi.requests('client-configs')
        .filter((request) => request.body.includes('model_switch_confirm')).length;
    const before = rulesAsked();
    await signIn(running());
    try {
      await eventually(() => expect(rulesAsked()).toBeGreaterThan(before));
      await openFromSidebar('An older question');
      await answered('An older answer');
      const pick = async (from: string, to: string): Promise<HTMLElement> => {
        await press(() => conversation().getByRole('button', { name: starts(from) }));
        await press(() => screen.getByRole('menuitem', { name: starts(label.switchProvider) }));
        await press(() => screen.getByRole('menuitemradio', { name: label.kimiSubscription }));
        await press(() => screen.getByRole('menuitemradio', { name: to }));
        await press(() => conversation().getByRole('button', { name: to }));
        return eventually(() => screen.getByRole('dialog', { name: label.modelSwitchDialog }));
      };
      const gone = (): Promise<void> =>
        eventually(() =>
          expect(screen.queryByRole('dialog', { name: label.modelSwitchDialog })).toBeNull(),
        );
      const first = await pick(APP_MODEL, 'Kimi second');
      await press(() => within(first).getByRole('button', { name: label.cancel }));
      await gone();
      await eventually(() => conversation().getByRole('button', { name: starts(APP_MODEL) }));
      const second = await pick(APP_MODEL, 'Kimi second');
      await press(() => within(second).getByRole('button', { name: starts(label.continueAsIs) }));
      await gone();
      await eventually(() => conversation().getByRole('button', { name: 'Kimi second' }));
    } finally {
      await signOut(running());
    }
  });

  it('opens the new-project dialog from the project list above the message field, and the folder picker twice', async () => {
    await newSession();
    await press(() => conversation().getByRole('button', { name: 'workspace' }));
    await press(() => screen.getByRole('button', { name: label.newProjectFromGate }));
    const dialog = await eventually(() =>
      screen.getByRole('dialog', { name: label.newProjectDialog }),
    );
    for (const _round of [1, 2]) {
      await press(() => within(dialog).getByRole('button', { name: label.pickFolders }));
      const picker = await eventually(() => screen.getByRole('dialog', { name: label.addProject }));
      await press(() => within(picker).getAllByRole('button', { name: label.close })[0]!);
      await eventually(() =>
        expect(screen.queryByRole('dialog', { name: label.addProject })).toBeNull(),
      );
    }
    await press(() => within(dialog).getByRole('button', { name: label.cancel }));
    await eventually(() =>
      expect(screen.queryByRole('dialog', { name: label.newProjectDialog })).toBeNull(),
    );
  });

  it('keeps the notification sound and automatic title choices after Settings closes', async () => {
    const settings = await openSettings();
    const sound = () => screen.getByRole('switch', { name: label.notifySound });
    const before = sound().getAttribute('aria-checked');
    await press(() => sound());
    await eventually(() => expect(sound().getAttribute('aria-checked')).not.toBe(before));
    await press(() => within(settings).getByRole('tab', { name: label.agentTab }));
    const title = () => screen.getByRole('switch', { name: label.autoTitle });
    const titleBefore = await eventually(() => title().getAttribute('aria-checked'));
    await press(() => title());
    await eventually(() => expect(title().getAttribute('aria-checked')).not.toBe(titleBefore));
    await closeSettings();
    const again = await openSettings();
    expect(sound().getAttribute('aria-checked')).not.toBe(before);
    await press(() => sound());
    await press(() => within(again).getByRole('tab', { name: label.agentTab }));
    await eventually(() => expect(title().getAttribute('aria-checked')).not.toBe(titleBefore));
    await press(() => title());
    await eventually(() => expect(title().getAttribute('aria-checked')).toBe(titleBefore));
    await closeSettings();
  });
});
