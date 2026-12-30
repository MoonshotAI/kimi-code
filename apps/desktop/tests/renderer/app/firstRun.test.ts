// @vitest-environment jsdom
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  conversation,
  eventually,
  press,
  screen,
  sendMessage,
  sidebar,
  signIn,
  signOut,
  useApp,
  within,
} from './support/app';
import { label } from './support/labels';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 180_000 });

const running = useApp({ kimiAccount: true });

describe('a first-time user without a project', () => {
  it('is asked for a project by the first message, and the message goes out once the project exists', async () => {
    await mkdir(join(running().home.home, 'lighthouse'));
    sidebar().getByText(label.noProject);
    running().model.script(say('Welcome aboard'));
    await sendMessage('Hello from a new machine');
    const ask = await eventually(() =>
      screen.getByRole('dialog', { name: label.chooseProjectFirst }),
    );
    expect(running().model.requests('main')).toEqual([]);
    await press(() => within(ask).getByRole('button', { name: label.newProjectDialog }));
    const dialog = await eventually(() =>
      screen.getByRole('dialog', { name: label.newProjectDialog }),
    );
    await press(() => within(dialog).getByRole('button', { name: label.pickFolders }));
    const picker = await eventually(() => screen.getByRole('dialog', { name: label.addProject }));
    await press(() => within(picker).getByRole('checkbox', { name: 'lighthouse' }));
    await press(() => within(picker).getByRole('button', { name: label.addFolders(1) }));
    await press(() => within(dialog).getByRole('button', { name: label.createProject }));
    await eventually(() => {
      const shown = conversation()
        .queryAllByRole('listitem')
        .map((entry) => entry.textContent ?? '');
      expect(shown.some((text) => text.includes('Welcome aboard'))).toBe(true);
    });
    expect(
      running()
        .model.requests('main')
        .map((request) => request.userTextsSinceReply),
    ).toEqual([['Hello from a new machine']]);
    sidebar().getByText('lighthouse');
  });

  it('signs in from the sidebar, sees the account name and can send feedback', async () => {
    await signIn(running());
    const account = sidebar().getByRole('button', { name: new RegExp(running().kimi.nickname) });
    const track = vi.fn();
    vi.stubGlobal('kimiDesktop', { track });
    onTestFinished(() => void vi.unstubAllGlobals());
    const openFromSidebar = async (): Promise<void> => {
      await press(() => account);
      await press(() => screen.getByRole('menuitem', { name: label.feedback }));
    };
    for (const [source, open, way] of [
      ['user_menu', openFromSidebar, label.cancel],
      ['command', () => sendMessage('/feedback'), label.close],
    ] as const) {
      await open();
      const feedback = await eventually(() =>
        screen.getByRole('dialog', { name: label.feedbackDialog }),
      );
      await press(() => within(feedback).getByRole('button', { name: way }));
      await eventually(() =>
        expect(screen.queryByRole('dialog', { name: label.feedbackDialog })).toBeNull(),
      );
      expect(track).toHaveBeenCalledWith(
        'global_feedback_dialog',
        expect.objectContaining({ action: 'opened', source }),
      );
    }
    await signOut(running());
    sidebar().getByRole('button', { name: label.notSignedIn });
  });
});
