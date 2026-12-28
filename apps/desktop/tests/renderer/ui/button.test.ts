// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, IconResolverKey, Link, RefreshIconButton } from '../../../src/renderer/ui';

let app: App | undefined;
let host: HTMLDivElement | undefined;

function mount(component: Parameters<typeof createApp>[0]): HTMLDivElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(component);
  app.provide(IconResolverKey, (name) => defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return host;
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('Link', () => {
  it('renders a real button when href is omitted and emits clicks', async () => {
    const onClick = vi.fn();
    const el = mount({ setup: () => () => h(Link, { onClick }, () => '复制链接') });
    await nextTick();
    const button = el.querySelector('button.ui-link') as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    expect(button?.type).toBe('button');
    button?.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('disables the button mode when disabled', async () => {
    const onClick = vi.fn();
    const el = mount({ setup: () => () => h(Link, { disabled: true, onClick }, () => '复制链接') });
    await nextTick();
    const button = el.querySelector('button.ui-link') as HTMLButtonElement | null;
    expect(button?.disabled).toBe(true);
    button?.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps anchor semantics and external rel when href is provided', async () => {
    const el = mount({ setup: () => () => h(Link, { href: 'https://example.com', external: true }, () => '打开链接') });
    await nextTick();
    const anchor = el.querySelector('a.ui-link');
    expect(anchor?.getAttribute('href')).toBe('https://example.com');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(el.querySelector('button')).toBeNull();
  });

  it('supports muted color and opt-in underline without default underline', async () => {
    const el = mount({
      setup: () => () => [
        h(Link, { variant: 'muted', underline: true }, () => '复制链接'),
        h(Link, null, () => '操作参数'),
      ],
    });
    await nextTick();
    const [muted, plain] = [...el.querySelectorAll('button.ui-link')];
    expect(muted?.classList.contains('ui-link--muted')).toBe(true);
    expect(muted?.classList.contains('ui-link--underline')).toBe(true);
    expect(plain?.classList.contains('ui-link--underline')).toBe(false);
  });
});

describe('Button', () => {
  it('exposes outlined variant and danger modifier', async () => {
    const el = mount({
      setup: () => () => [
        h(Button, { variant: 'outlined' }, () => '获取模型列表'),
        h(Button, { variant: 'primary', danger: true }, () => '永久删除'),
        h(Button, { variant: 'secondary', danger: true }, () => '删除供应商'),
      ],
    });
    await nextTick();
    const [outlined, primaryDanger, secondaryDanger] = [...el.querySelectorAll('button.ui-button')];
    expect(outlined?.classList.contains('ui-button--outlined')).toBe(true);
    expect(primaryDanger?.classList.contains('ui-button--primary')).toBe(true);
    expect(primaryDanger?.classList.contains('ui-button--danger')).toBe(true);
    expect(secondaryDanger?.classList.contains('ui-button--secondary')).toBe(true);
    expect(secondaryDanger?.classList.contains('ui-button--danger')).toBe(true);
  });

  it('hides content visually during loading while keeping its accessible name and width', async () => {
    const onClick = vi.fn();
    const el = mount({
      setup: () => () => h(Button, { loading: true, onClick }, () => '保存'),
    });
    await nextTick();
    const button = el.querySelector('button.ui-button') as HTMLButtonElement;
    const content = button.querySelector('.ui-button__content') as HTMLElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.classList.contains('is-loading')).toBe(true);
    expect(content.textContent).toContain('保存');
    expect(content.getAttribute('aria-hidden')).toBeNull();
    expect(button.querySelector('.ui-button__spinner')).not.toBeNull();
    button.click();
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('RefreshIconButton', () => {
  it('suppresses duplicate clicks while loading and restores activation once idle', async () => {
    const loading = ref(false);
    const onClick = vi.fn(() => {
      loading.value = true;
    });
    const el = mount({
      setup: () => () => h(RefreshIconButton, { label: '刷新', loading: loading.value, onClick }),
    });
    await nextTick();
    const button = el.querySelector('button.ui-icon-button') as HTMLButtonElement;
    button.focus();
    button.click();
    await nextTick();

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');

    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    loading.value = false;
    await nextTick();
    button.click();
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it.each([
    { elapsed: 0, expectedTurns: 1 },
    { elapsed: 150, expectedTurns: 1 },
    { elapsed: 700, expectedTurns: 1 },
    { elapsed: 950, expectedTurns: 2 },
  ])(
    'completes turn $expectedTurns when loading settles at $elapsed ms and resumes if reloaded mid-turn',
    async ({ elapsed, expectedTurns }) => {
      const updateTiming = vi.fn();
      const fakeAnimation = {
        currentTime: elapsed,
        effect: { updateTiming },
        onfinish: null as (() => void) | null,
        oncancel: null as (() => void) | null,
        cancel: vi.fn(),
      };

      const loading = ref(false);
      const el = mount({
        setup: () => () => h(RefreshIconButton, { label: '刷新', loading: loading.value }),
      });
      await nextTick();
      const glyph = el.querySelector('.ui-refresh-icon-button__glyph') as HTMLElement;
      const animateSpy = vi.fn(() => fakeAnimation as unknown as Animation);
      glyph.animate = animateSpy;

      loading.value = true;
      await nextTick();
      expect(animateSpy).toHaveBeenCalledOnce();
      expect(glyph.hasAttribute('data-spinning')).toBe(true);

      loading.value = false;
      await nextTick();
      expect(updateTiming).toHaveBeenLastCalledWith({ iterations: expectedTurns });
      expect(glyph.hasAttribute('data-spinning')).toBe(true);

      loading.value = true;
      await nextTick();
      expect(updateTiming).toHaveBeenLastCalledWith({ iterations: Infinity });

      loading.value = false;
      await nextTick();
      expect(updateTiming).toHaveBeenLastCalledWith({ iterations: expectedTurns });

      fakeAnimation.onfinish?.();
      await nextTick();
      expect(glyph.hasAttribute('data-spinning')).toBe(false);
    },
  );
});
