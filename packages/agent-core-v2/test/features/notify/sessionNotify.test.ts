import { describe, expect, it } from 'vitest';

import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { SessionNotify } from '#/features/notify/sessionNotify';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import type { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';

import { stubFlag } from '../../app/flag/stubs';

const LEGACY_PROMPT =
  "Keep progress notes between tool calls to a sentence or two. When `NotifyUser` is available, use it proactively to keep the end user informed while you work: for a multi-step task, send an early update.";

function load(options: {
  readonly stored?: { readonly enabled: boolean };
  readonly prompts?: readonly string[];
  readonly available?: boolean;
}): Promise<{ readonly enabled: boolean; readonly stored: unknown }> {
  const documents = new Map<string, unknown>();
  if (options.stored !== undefined) documents.set('session/notify/state.json', options.stored);
  const store = {
    get: async (scope: string, key: string) => documents.get(`${scope}/${key}`),
    set: async (scope: string, key: string, value: unknown) => {
      documents.set(`${scope}/${key}`, value);
    },
  } as unknown as IAtomicDocumentStore;
  const journal = {
    read: async function* () {
      for (const systemPrompt of options.prompts ?? []) yield { type: 'profile.bind', systemPrompt };
    },
  } as unknown as IAppendLogStore;
  const context = { scope: (key: string) => `session/${key}` } as unknown as ISessionContext;
  const bootstrap = {
    args: { uiCapabilities: options.available === false ? [] : ['update_panel'] },
  } as unknown as IBootstrapService;
  const notify = new SessionNotify(context, store, journal, stubFlag(true), bootstrap);
  return notify.ready.then(() => ({
    enabled: notify.enabled,
    stored: documents.get('session/notify/state.json'),
  }));
}

describe('SessionNotify', () => {
  it('keeps NotifyUser on for a legacy session whose first bind carried the guidance', async () => {
    await expect(load({ prompts: [LEGACY_PROMPT], available: false })).resolves.toEqual({
      enabled: true,
      stored: { enabled: true },
    });
  });

  it('turns NotifyUser off for a session without state whose first bind lacks the guidance', async () => {
    await expect(load({ prompts: ['You are Kimi Code CLI.', LEGACY_PROMPT] })).resolves.toEqual({
      enabled: false,
      stored: { enabled: false },
    });
  });

  it('uses the current availability for a session without a bind', async () => {
    await expect(load({})).resolves.toEqual({ enabled: true, stored: { enabled: true } });
  });

  it('prefers the stored state', async () => {
    await expect(load({ stored: { enabled: false }, prompts: [LEGACY_PROMPT] })).resolves.toMatchObject({
      enabled: false,
    });
  });
});
