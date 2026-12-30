// @vitest-environment jsdom
import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOAuthLoginFlow, type OAuthLoginStartResult } from '../../../src/renderer/client/composables/useOAuthLoginFlow';
import {
  createDesktopAuthWake,
  createWebAuthWake,
  createWebOAuthAutoOpen,
  type OAuthAuthWakeDriver,
  type OAuthAutoOpenDriver,
} from '../../../src/renderer/client/lib';

const PAGE = 'https://example.com/device?code=ABCD';

function started(flowId: string): OAuthLoginStartResult {
  return {
    flowId,
    provider: 'managed:kimi-code',
    status: 'pending',
    verificationUri: 'https://example.com/device',
    verificationUriComplete: PAGE,
    userCode: 'ABCD-EFGH',
    expiresIn: 900,
    interval: 60,
    expiresAt: '2027-01-01T00:00:00.000Z',
  };
}

const poll = vi.fn();
let scope = effectScope();

function signIn(authWake: OAuthAuthWakeDriver, autoOpen?: OAuthAutoOpenDriver) {
  return scope.run(() => useOAuthLoginFlow({
    onStartOAuthLogin: async () => started('flow-1'),
    onPollOAuthLogin: poll,
    onCancelOAuthLogin: async () => {},
    authWake,
    autoOpen,
  }))!;
}

function setVisibility(value: DocumentVisibilityState): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(value);
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  scope = effectScope();
  poll.mockReset().mockResolvedValue({ flowId: 'flow-1', status: 'pending' });
});

afterEach(() => {
  scope.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('coming back from the browser during sign-in', () => {
  it('checks at once when the Web page is looked at again, and stops when sign-in is done', async () => {
    const flow = signIn(createWebAuthWake());
    window.dispatchEvent(new Event('focus'));
    expect(poll).not.toHaveBeenCalled();

    await flow.startFlow();
    setVisibility('hidden');
    expect(poll).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(poll).toHaveBeenCalledTimes(1);
    await poll.mock.results[0]!.value;

    poll.mockResolvedValue({ flowId: 'flow-1', status: 'authenticated' });
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(flow.step.value).toBe('success'));
    window.dispatchEvent(new Event('focus'));
    setVisibility('visible');
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('checks at once when the desktop app gets the sign-in link or the focus back', async () => {
    let link!: () => void;
    const off = vi.fn();
    vi.stubGlobal('kimiDesktop', { onDeepLinkAuth: (run: () => void) => { link = run; return off; } });
    const flow = signIn(createDesktopAuthWake());
    await flow.startFlow();
    link();
    expect(poll).toHaveBeenCalledTimes(1);
    await poll.mock.results[0]!.value;
    window.dispatchEvent(new Event('focus'));
    expect(poll).toHaveBeenCalledTimes(2);
    expect(off).not.toHaveBeenCalled();
    flow.cancelFlow();
    expect(off).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: 'has no sign-in link support', bridge: {} },
    { name: 'fails to register for the link', bridge: { onDeepLinkAuth: () => { throw new Error('closed'); } } },
  ])('still checks on focus when the desktop app $name', async ({ bridge }) => {
    vi.stubGlobal('kimiDesktop', bridge);
    const flow = signIn(createDesktopAuthWake());
    await flow.startFlow();
    window.dispatchEvent(new Event('focus'));
    expect(poll).toHaveBeenCalledTimes(1);
    scope.stop();
    window.dispatchEvent(new Event('focus'));
    expect(poll).toHaveBeenCalledTimes(1);
  });
});

describe('browser tab opened for sign-in', () => {
  it('fills the tab opened by the click, brings it back, and closes it when sign-in is given up', async () => {
    const tab = { closed: false, opener: window as unknown, location: { href: '' }, focus: vi.fn(), close: vi.fn() };
    const openWindow = vi.fn(() => tab);
    vi.stubGlobal('open', openWindow);
    const driver = createWebOAuthAutoOpen();
    const flow = signIn(createWebAuthWake(), driver);
    await flow.startFlow();
    expect(openWindow).toHaveBeenCalledExactlyOnceWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe(PAGE);
    expect(flow.autoOpenBlocked.value).toBe(false);

    expect(driver.openUrl(PAGE, 'flow-1')).toBe(true);
    expect(tab.focus).toHaveBeenCalledTimes(1);
    expect(tab.close).not.toHaveBeenCalled();
    flow.cancelFlow();
    expect(tab.close).toHaveBeenCalledTimes(1);

    await flow.startFlow();
    tab.closed = true;
    expect(driver.openUrl(PAGE, 'flow-1')).toBe(false);
    expect(tab.focus).toHaveBeenCalledTimes(1);
  });

  it('asks for a manual click when the browser blocks the tab', async () => {
    vi.stubGlobal('open', () => null);
    const flow = signIn(createWebAuthWake(), createWebOAuthAutoOpen());
    await flow.startFlow();
    expect(flow.step.value).toBe('device-code');
    expect(flow.autoOpenBlocked.value).toBe(true);
  });
});
