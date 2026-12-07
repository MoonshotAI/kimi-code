import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  consumeSessionIntent,
  notifyPluginsShelfEvent,
  openArchivedSettings,
  openModelPicker,
  registerArchivedSettingsOpener,
  registerModelPickerOpener,
  setPluginsShelfEventHandler,
  setSessionIntentConsumer,
  type PluginsShelfEvent,
  type SessionCreatedSource,
} from '../src/contracts';

function toTray(fallback: SessionCreatedSource): SessionCreatedSource {
  return fallback === 'sidebar' ? 'tray' : fallback;
}

afterEach(() => {
  setSessionIntentConsumer(null);
  setPluginsShelfEventHandler(null);
  registerArchivedSettingsOpener(vi.fn<() => void>());
  registerModelPickerOpener(vi.fn<(sessionId?: string) => Promise<void>>(() => Promise.resolve()));
});

describe('consumeSessionIntent', () => {
  it('returns the fallback when no consumer is registered', () => {
    expect(consumeSessionIntent('sidebar')).toBe('sidebar');
  });

  it('delegates to the registered consumer and resets on null', () => {
    const consumer = vi.fn<(fallback: SessionCreatedSource) => SessionCreatedSource>(toTray);
    setSessionIntentConsumer(consumer);

    expect(consumeSessionIntent('sidebar')).toBe('tray');
    expect(consumer).toHaveBeenCalledWith('sidebar');

    setSessionIntentConsumer(null);
    expect(consumeSessionIntent('shortcut')).toBe('shortcut');
  });
});

describe('notifyPluginsShelfEvent', () => {
  it('returns false when no handler is registered', () => {
    expect(notifyPluginsShelfEvent({ type: 'pluginsChanged' })).toBe(false);
  });

  it('forwards plugins and capability events to the registered handler and resets on null', () => {
    const handler = vi.fn<(event: PluginsShelfEvent) => void>();
    setPluginsShelfEventHandler(handler);

    expect(notifyPluginsShelfEvent({ type: 'pluginsChanged' })).toBe(true);
    const capabilityEvent = {
      type: 'capabilityChanged',
      capabilityId: 'cap-1',
      install: { running: false },
    } as const;
    expect(notifyPluginsShelfEvent(capabilityEvent)).toBe(true);
    expect(handler).toHaveBeenNthCalledWith(1, { type: 'pluginsChanged' });
    expect(handler).toHaveBeenNthCalledWith(2, capabilityEvent);

    setPluginsShelfEventHandler(null);
    expect(notifyPluginsShelfEvent({ type: 'pluginsChanged' })).toBe(false);
  });
});

describe('dialog openers', () => {
  it('does nothing when no opener is registered', async () => {
    expect(() => {
      openArchivedSettings();
    }).not.toThrow();
    await expect(openModelPicker('s1')).resolves.toBeUndefined();
  });

  it('invokes the registered archived settings and model picker openers', async () => {
    const openArchived = vi.fn<() => void>();
    const openPicker = vi.fn<(sessionId?: string) => Promise<void>>(() => Promise.resolve());
    registerArchivedSettingsOpener(openArchived);
    registerModelPickerOpener(openPicker);

    openArchivedSettings();
    await openModelPicker('s1');
    await openModelPicker();

    expect(openArchived).toHaveBeenCalledOnce();
    expect(openPicker).toHaveBeenNthCalledWith(1, 's1');
    expect(openPicker).toHaveBeenNthCalledWith(2, undefined);
  });
});
