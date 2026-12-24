// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = 'kimi-web.inline-slash-trigger';

function stubStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  });
  return map;
}

afterEach(() => {
  vi.resetModules();
});

describe('useInlineSlashTrigger', () => {
  it('defaults ON when storage is empty', async () => {
    stubStorage();
    const { useInlineSlashTrigger } = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    expect(useInlineSlashTrigger().inlineSlashTrigger.value).toBe(true);
  });

  it("reads only an exact '0' as OFF", async () => {
    stubStorage({ [KEY]: '0' });
    const { useInlineSlashTrigger } = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    expect(useInlineSlashTrigger().inlineSlashTrigger.value).toBe(false);
  });

  it.each(['1', 'true', '00', ' 0', '0 ', 'no'])('keeps ON for stored value %j', async (value) => {
    stubStorage({ [KEY]: value });
    const { useInlineSlashTrigger } = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    expect(useInlineSlashTrigger().inlineSlashTrigger.value).toBe(true);
  });

  it('shares the setting and persists it across a reload', async () => {
    const map = stubStorage({ 'kimi-web.draft.s1': 'keep this draft' });
    const first = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    const one = first.useInlineSlashTrigger();
    const two = first.useInlineSlashTrigger();
    one.setInlineSlashTrigger(false);
    expect(two.inlineSlashTrigger.value).toBe(false);
    expect(map.get(KEY)).toBe('0');
    expect(map.get('kimi-web.draft.s1')).toBe('keep this draft');

    vi.resetModules();
    const reloaded = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    expect(reloaded.useInlineSlashTrigger().inlineSlashTrigger.value).toBe(false);
    reloaded.useInlineSlashTrigger().setInlineSlashTrigger(true);
    expect(map.get(KEY)).toBe('1');
    expect(map.get('kimi-web.draft.s1')).toBe('keep this draft');
  });

  it('stays ON after a reload when storage throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    const first = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    expect(first.useInlineSlashTrigger().inlineSlashTrigger.value).toBe(true);
    expect(() => first.useInlineSlashTrigger().setInlineSlashTrigger(false)).not.toThrow();

    vi.resetModules();
    const reloaded = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    expect(reloaded.useInlineSlashTrigger().inlineSlashTrigger.value).toBe(true);
  });

  it('syncs from storage events in other windows and ignores unrelated keys', async () => {
    stubStorage();
    const { useInlineSlashTrigger } = await import('../../../src/renderer/client/composables/useInlineSlashTrigger');
    const { inlineSlashTrigger } = useInlineSlashTrigger();

    window.dispatchEvent(new StorageEvent('storage', { key: 'kimi-web.paste-image-auto-mention', newValue: '1' }));
    expect(inlineSlashTrigger.value).toBe(true);

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: '0' }));
    expect(inlineSlashTrigger.value).toBe(false);

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }));
    expect(inlineSlashTrigger.value).toBe(true);
  });
});
