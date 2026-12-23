// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canTogglePluginDebugDevTools,
  openPluginDebugWindow,
  parsePluginDebugQuery,
  togglePluginDebugDevTools,
} from '../../../src/renderer/client/plugins';

describe('openPluginDebugWindow and pluginDebug query helpers', () => {
  const originalOpen = window.open;

  beforeEach(() => {
    delete (window as { kimiDesktop?: unknown }).kimiDesktop;
    window.history.replaceState({}, '', '/?workspace=alpha');
  });

  afterEach(() => {
    delete (window as { kimiDesktop?: unknown }).kimiDesktop;
    window.open = originalOpen;
  });

  it('parses and trims pluginDebug from location search while ignoring blank values', () => {
    expect(parsePluginDebugQuery('')).toBeNull();
    expect(parsePluginDebugQuery('?foo=1')).toBeNull();
    expect(parsePluginDebugQuery('?pluginDebug=   ')).toBeNull();
    expect(parsePluginDebugQuery('?pluginDebug=%20acme-plugin%20')).toBe('acme-plugin');
  });

  it('delegates to desktop bridge openPluginDebugWindow when available', async () => {
    const openSpy = vi.fn(async () => ({ opened: true, reused: false }));
    const windowOpenSpy = vi.fn();
    window.open = windowOpenSpy as unknown as typeof window.open;
    (window as { kimiDesktop?: unknown }).kimiDesktop = {
      openPluginDebugWindow: openSpy,
    };

    const result = await openPluginDebugWindow({
      pluginId: ' sample-plugin ',
      pluginName: ' Sample Plugin ',
    });

    expect(result).toEqual({ opened: true, mode: 'desktop' });
    expect(openSpy).toHaveBeenCalledExactlyOnceWith({
      pluginId: 'sample-plugin',
      pluginName: 'Sample Plugin',
    });
    expect(windowOpenSpy).not.toHaveBeenCalled();
  });

  it('falls back to window.open with ?pluginDebug=<id> on web when desktop bridge is absent', async () => {
    const windowOpenSpy = vi.fn(() => null);
    window.open = windowOpenSpy as unknown as typeof window.open;

    const result = await openPluginDebugWindow({
      pluginId: 'web-plugin',
      pluginName: 'Web Plugin',
    });

    expect(result).toEqual({ opened: true, mode: 'web' });
    expect(windowOpenSpy).toHaveBeenCalledExactlyOnceWith(
      `${window.location.origin}/?workspace=alpha&pluginDebug=web-plugin`,
      'kimi-plugin-debug-web-plugin',
      'noopener',
    );
  });

  it('returns opened=false for empty pluginId', async () => {
    await expect(openPluginDebugWindow({ pluginId: '   ' })).resolves.toEqual({
      opened: false,
      mode: 'none',
    });
  });

  it('toggles plugin debug DevTools only when desktop bridge provides togglePluginDebugDevTools', async () => {
    expect(canTogglePluginDebugDevTools()).toBe(false);
    await expect(togglePluginDebugDevTools()).resolves.toEqual({ opened: false });

    const toggleSpy = vi.fn(async () => ({ opened: true }));
    (window as { kimiDesktop?: unknown }).kimiDesktop = {
      togglePluginDebugDevTools: toggleSpy,
    };

    expect(canTogglePluginDebugDevTools()).toBe(true);
    await expect(togglePluginDebugDevTools()).resolves.toEqual({ opened: true });
    expect(toggleSpy).toHaveBeenCalledOnce();
  });
});
