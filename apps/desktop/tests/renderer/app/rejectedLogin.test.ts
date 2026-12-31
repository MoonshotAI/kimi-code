// @vitest-environment jsdom
import { say } from '@moonshot-ai/testkit/model';
import { describe, expect, it, vi } from 'vitest';

import {
  APP_MODEL,
  conversation,
  eventually,
  finishSignIn,
  press,
  screen,
  sendMessage,
  sidebar,
  signIn,
  signOut,
  useApp,
  within,
} from './support/app';
import { label, starts } from './support/labels';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

function said(text: string): HTMLElement {
  const [item] = conversation()
    .queryAllByRole('listitem')
    .filter((entry) => (entry.textContent ?? '').includes(text));
  if (item === undefined) throw new Error(`The conversation does not show ${JSON.stringify(text)}`);
  return item;
}

async function answered(text: string): Promise<void> {
  await eventually(() => {
    said(text);
    if (conversation().queryByRole('button', { name: label.interrupt }) !== null)
      throw new Error('The turn is still running');
  });
}

const running = useApp({
  ready: () => said('An earlier answer'),
  kimiAccount: { models: [{ id: 'kimi-first', display_name: 'Kimi first' }] },
  before: async (kap, model) => {
    model.script(say('An earlier answer'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'An earlier question');
    await kap.waitIdle(session.id);
  },
});

describe('a signed-in user whose login the account service rejects mid-conversation', () => {
  it('is told once to sign in again, signs in from the failed turn and carries on', async () => {
    const app = running();
    await signIn(app);
    try {
      await press(() => conversation().getByRole('button', { name: starts(APP_MODEL) }));
      await press(() => screen.getByRole('menuitem', { name: starts(label.switchProvider) }));
      await press(() => screen.getByRole('menuitemradio', { name: label.kimiSubscription }));
      await press(() => screen.getByRole('menuitemradio', { name: 'Kimi first' }));
      await press(() => conversation().getByRole('button', { name: 'Kimi first' }));
      await eventually(() => expect(screen.queryByRole('menuitemradio', { name: 'Kimi first' })).toBeNull());
      app.model.script(say('An answer while signed in'));
      await sendMessage('A question while signed in');
      await answered('An answer while signed in');

      app.kimi.expireAccessToken();
      app.kimi.accountReply('refresh', {
        status: 401,
        body: { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid' },
      });
      const modelCalls = app.model.requests('main').length;
      await sendMessage('A question after the login was rejected');

      const prompt = await eventually(() =>
        screen.getByRole('dialog', { name: label.signInExpired }),
      );
      expect(prompt.textContent).toContain(label.signInExpiredHint);
      await press(() => within(prompt).getByRole('button', { name: label.cancel }));
      await eventually(() =>
        expect(screen.queryByRole('dialog', { name: label.signInExpired })).toBeNull(),
      );

      const failed = await eventually(() => conversation().getByRole('alert'));
      expect(failed.textContent).toContain(label.signInExpiredHint);
      expect(within(failed).queryByRole('button', { name: label.continueTurn })).toBeNull();
      sidebar().getByRole('button', { name: label.notSignedIn });
      expect(app.model.requests('main')).toHaveLength(modelCalls);
      expect(app.kimi.requests('refresh')).toHaveLength(1);

      const before = app.kimi.signIns().length;
      await press(() => within(failed).getByRole('button', { name: label.signInAgain }));
      await finishSignIn(app, before);
      expect(screen.queryByRole('dialog', { name: label.signInExpired })).toBeNull();

      app.model.script(say('An answer after signing in again'));
      await press(() =>
        within(conversation().getByRole('alert')).getByRole('button', { name: label.continueTurn }),
      );
      await answered('An answer after signing in again');
      expect(conversation().queryByRole('alert')).toBeNull();
    } finally {
      if (sidebar().queryByRole('button', { name: label.notSignedIn }) === null) await signOut(app);
    }
  });
});
