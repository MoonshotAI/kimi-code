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
  type SessionCreatedSource,
} from '../../../src/renderer/client/contracts';

afterEach(() => {
  setSessionIntentConsumer(null);
  setPluginsShelfEventHandler(null);
  registerArchivedSettingsOpener(() => {});
  registerModelPickerOpener(async () => {});
});

describe('consumeSessionIntent', () => {
  it('returns the fallback when no consumer is registered', () => {
    expect(consumeSessionIntent('sidebar')).toBe('sidebar');
  });

  it('delegates to the registered consumer and resets on null', () => {
    const consumer = vi.fn((fallback: SessionCreatedSource): SessionCreatedSource =>
      fallback === 'sidebar' ? 'tray' : fallback,
    );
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
    const handler = vi.fn();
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
    expect(() => openArchivedSettings()).not.toThrow();
    await expect(openModelPicker('s1')).resolves.toBeUndefined();
  });

  it('invokes the registered archived settings and model picker openers', async () => {
    const openArchived = vi.fn();
    const openPicker = vi.fn(async (_sessionId?: string) => {});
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
