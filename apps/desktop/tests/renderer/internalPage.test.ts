import { describe, expect, it, vi } from 'vitest';
import type { AppModel } from '@moonshot-ai/app-core/api';
import { serializeMention } from '@moonshot-ai/app-composer/model';
import {
  newSessionComposerText,
  parseInternalPage,
  resolveInternalPageModelId,
} from '../../src/renderer/internal-page/internalPage';
import {
  createInternalPageNavigator,
  type InternalPageHandlers,
} from '../../src/renderer/internal-page/useInternalPage';

describe('parseInternalPage', () => {
  it.each([
    ['auth/login', { kind: 'login' }],
    ['settings/account', { kind: 'settings', tab: 'account' }],
    ['settings/general', { kind: 'settings', tab: 'general' }],
    ['settings/providers', { kind: 'settings', tab: 'providers' }],
    ['settings/shortcuts', { kind: 'settings', tab: 'shortcuts' }],
    ['settings/lab', { kind: 'settings', tab: 'lab' }],
    ['plugins/marketplace', { kind: 'plugins', view: 'marketplace' }],
    ['plugins/installed', { kind: 'plugins', view: 'installed' }],
    ['plugins/detail?id=kimi-cu', { kind: 'plugin-detail', pluginId: 'kimi-cu' }],
    ['sessions/new', { kind: 'new-session' }],
    ['sessions/new?prompt=Review%20this%20PR', { kind: 'new-session', prompt: 'Review this PR' }],
    ['sessions/new?model_id=kimi-k3.2-flash', { kind: 'new-session', modelId: 'kimi-k3.2-flash' }],
    ['sessions/new?skill_id=code-review', { kind: 'new-session', skillId: 'code-review' }],
    [
      'sessions/new?prompt=%E5%AE%A1%E6%9F%A5&model_id=kimi-k3.2-flash&skill_id=code-review',
      { kind: 'new-session', prompt: '审查', modelId: 'kimi-k3.2-flash', skillId: 'code-review' },
    ],
  ])('opens %s', (link, page) => {
    expect(parseInternalPage(link)).toEqual(page);
  });

  it('tolerates surrounding slashes and spaces, and ignores empty or unknown parameters', () => {
    expect(parseInternalPage(' /settings/account/ ')).toEqual({ kind: 'settings', tab: 'account' });
    expect(parseInternalPage('sessions/new?prompt=&model_id=%20&from=banner')).toEqual({ kind: 'new-session' });
  });

  it.each([
    '',
    'settings',
    'settings/browser',
    'settings/account/extra',
    'auth/logout',
    'plugins/detail',
    'plugins/detail?id=',
    'sessions/open',
    'https://www.kimi.com/code',
  ])('cannot open %j', (link) => {
    expect(parseInternalPage(link)).toBeNull();
  });
});

describe('resolveInternalPageModelId', () => {
  const models: AppModel[] = [
    { id: 'openai/kimi-k3.2-flash', provider: 'openai', model: 'kimi-k3.2-flash', maxContextSize: 1 },
    { id: 'managed:kimi-code/kimi-k3.2-flash', provider: 'managed:kimi-code', model: 'kimi-k3.2-flash', maxContextSize: 1 },
    { id: 'kimi-code/k3.1-pro', provider: 'managed:kimi-code', model: 'kimi-code/k3.1-pro', maxContextSize: 1 },
  ];

  it('matches the full model id first', () => {
    expect(resolveInternalPageModelId(models, 'openai/kimi-k3.2-flash')).toBe('openai/kimi-k3.2-flash');
  });

  it('matches a model name, preferring the Kimi Code provider', () => {
    expect(resolveInternalPageModelId(models, 'kimi-k3.2-flash')).toBe('managed:kimi-code/kimi-k3.2-flash');
  });

  it('matches a Kimi Code server model id without the client prefix', () => {
    expect(resolveInternalPageModelId(models, 'k3.1-pro')).toBe('kimi-code/k3.1-pro');
  });

  it('finds nothing for an unknown model', () => {
    expect(resolveInternalPageModelId(models, 'kimi-k9')).toBeUndefined();
  });
});

describe('newSessionComposerText', () => {
  const skill = { name: 'code-review', path: '/skills/code-review/SKILL.md' };
  const pill = serializeMention({ kind: 'skill', ...skill });

  it('puts the skill pill before the prompt', () => {
    expect(newSessionComposerText({ prompt: 'Review this PR', skill })).toBe(`${pill} Review this PR`);
  });

  it('fills only the prompt or only the skill', () => {
    expect(newSessionComposerText({ prompt: 'Review this PR' })).toBe('Review this PR');
    expect(newSessionComposerText({ skill })).toBe(`${pill} `);
    expect(newSessionComposerText({})).toBe('');
  });
});

function handlers(overrides: Partial<InternalPageHandlers> = {}): InternalPageHandlers {
  return {
    signedIn: () => false,
    openLogin: vi.fn(),
    openSettings: vi.fn(),
    openPlugins: vi.fn(),
    openNewSession: vi.fn(),
    ...overrides,
  };
}

describe('createInternalPageNavigator', () => {
  it('opens each kind of page through its handler', () => {
    const h = handlers();
    const navigator = createInternalPageNavigator(h);

    expect(navigator.open('auth/login')).toBe(true);
    expect(navigator.open('settings/lab')).toBe(true);
    expect(navigator.open('plugins/installed')).toBe(true);
    expect(navigator.open('plugins/detail?id=kimi-cu')).toBe(true);
    expect(navigator.open('sessions/new?prompt=hi&skill_id=code-review')).toBe(true);

    expect(h.openLogin).toHaveBeenCalledTimes(1);
    expect(h.openSettings).toHaveBeenCalledWith('lab');
    expect(h.openPlugins).toHaveBeenNthCalledWith(1, { view: 'installed' });
    expect(h.openPlugins).toHaveBeenNthCalledWith(2, { pluginId: 'kimi-cu' });
    expect(h.openNewSession).toHaveBeenCalledWith({ prompt: 'hi', skillId: 'code-review' });
  });

  it('refuses an address it cannot open', () => {
    const navigator = createInternalPageNavigator(handlers());

    expect(navigator.canOpen('settings/unknown')).toBe(false);
    expect(navigator.open('settings/unknown')).toBe(false);
  });

  it('offers login only to a signed-out user', () => {
    let signedIn = false;
    const h = handlers({ signedIn: () => signedIn });
    const navigator = createInternalPageNavigator(h);

    expect(navigator.canOpen('auth/login')).toBe(true);

    signedIn = true;

    expect(navigator.canOpen('auth/login')).toBe(false);
    expect(navigator.open('auth/login')).toBe(false);
    expect(navigator.canOpen('settings/account')).toBe(true);
  });
});
