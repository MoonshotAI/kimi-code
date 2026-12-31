// @vitest-environment jsdom
import { nextTick, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LogBlock from '../../../src/renderer/ui/components/ui/LogBlock.vue';
import { cleanup, msg, render, settle } from '../features/helpers/dom';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubClipboard(writeText = vi.fn(async () => undefined)) {
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  return writeText;
}

function copyButton(host: HTMLElement): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>('.ui-log-block__copy');
}

function iconName(host: HTMLElement): string | undefined {
  const icon = copyButton(host)?.querySelector('.ui-copy-check');
  if (!icon) return undefined;
  return icon.classList.contains('is-copied') ? 'check' : 'copy';
}

describe('LogBlock', () => {
  it('renders monospace text in a focusable scroll region with a default 120px max height', () => {
    const { host } = render(LogBlock, { text: 'line 1\nline 2' });
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;
    const content = block.querySelector<HTMLPreElement>('.ui-log-block__content')!;

    expect(content.tagName).toBe('PRE');
    expect(content.textContent).toBe('line 1\nline 2');
    expect(content.tabIndex).toBe(0);
    expect(block.classList.contains('ui-log-block--copyable')).toBe(true);
    expect(block.style.getPropertyValue('--ui-log-block-max-height')).toBe('120px');
    expect(copyButton(host)?.getAttribute('aria-label')).toBe(msg('common.copy'));
    expect(iconName(host)).toBe('copy');
  });

  it.each([
    [80, '80px'],
    ['8rem', '8rem'],
  ] as const)('accepts maxHeight %s as %s', (maxHeight, expected) => {
    const { host } = render(LogBlock, { text: 'log', maxHeight });
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;
    expect(block.style.getPropertyValue('--ui-log-block-max-height')).toBe(expected);
  });

  it('omits the copy action when copyable is false', () => {
    const { host } = render(LogBlock, { text: 'read only', copyable: false });
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;
    expect(block.classList.contains('ui-log-block--copyable')).toBe(false);
    expect(copyButton(host)).toBeNull();
    expect(block.querySelector('.ui-log-block__status')).toBeNull();
  });

  it('copies text, announces the copied state, emits copy, and resets after 1200ms by default', async () => {
    vi.useFakeTimers();
    const writeText = stubClipboard();
    const onCopy = vi.fn();
    const { host } = render(LogBlock, { text: 'raw output', onCopy });
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;
    const status = block.querySelector<HTMLElement>('.ui-log-block__status')!;

    expect(status.textContent).toBe('');
    copyButton(host)!.click();
    await settle();

    expect(writeText).toHaveBeenCalledExactlyOnceWith('raw output');
    expect(onCopy).toHaveBeenCalledExactlyOnceWith('raw output');
    expect(block.classList.contains('is-copied')).toBe(true);
    expect(copyButton(host)?.getAttribute('aria-label')).toBe(msg('settings.copied'));
    expect(iconName(host)).toBe('check');
    expect(status.textContent).toBe(msg('settings.copied'));

    vi.advanceTimersByTime(1199);
    await nextTick();
    expect(block.classList.contains('is-copied')).toBe(true);
    expect(iconName(host)).toBe('check');

    vi.advanceTimersByTime(1);
    await nextTick();
    expect(block.classList.contains('is-copied')).toBe(false);
    expect(copyButton(host)?.getAttribute('aria-label')).toBe(msg('common.copy'));
    expect(iconName(host)).toBe('copy');
    expect(status.textContent).toBe('');
  });

  it('honors custom copyLabel, copiedLabel, and copyResetMs', async () => {
    vi.useFakeTimers();
    stubClipboard();
    const { host } = render(LogBlock, {
      text: 'detail',
      copyLabel: 'Copy error details',
      copiedLabel: 'Error details copied',
      copyResetMs: 400,
    });
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;

    expect(copyButton(host)?.getAttribute('aria-label')).toBe('Copy error details');
    copyButton(host)!.click();
    await settle();
    expect(copyButton(host)?.getAttribute('aria-label')).toBe('Error details copied');
    expect(block.querySelector('.ui-log-block__status')?.textContent).toBe('Error details copied');

    vi.advanceTimersByTime(400);
    await nextTick();
    expect(copyButton(host)?.getAttribute('aria-label')).toBe('Copy error details');
    expect(iconName(host)).toBe('copy');
  });

  it('stays idle and does not emit copy when the clipboard write fails', async () => {
    stubClipboard(vi.fn(async () => {
      throw new Error('denied');
    }));
    const onCopy = vi.fn();
    const { host } = render(LogBlock, { text: 'secret', onCopy });
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;

    copyButton(host)!.click();
    await settle();

    expect(onCopy).not.toHaveBeenCalled();
    expect(block.classList.contains('is-copied')).toBe(false);
    expect(iconName(host)).toBe('copy');
    expect(block.querySelector('.ui-log-block__status')?.textContent).toBe('');
  });

  it('clears the copied state when text changes', async () => {
    vi.useFakeTimers();
    stubClipboard();
    const text = ref('first');
    const { host } = render(LogBlock, () => ({ text: text.value }));
    const block = host.querySelector<HTMLElement>('.ui-log-block')!;

    copyButton(host)!.click();
    await settle();
    expect(block.classList.contains('is-copied')).toBe(true);

    text.value = 'second';
    await nextTick();
    expect(block.classList.contains('is-copied')).toBe(false);
    expect(iconName(host)).toBe('copy');
    expect(block.querySelector('.ui-log-block__content')?.textContent).toBe('second');
  });
});
