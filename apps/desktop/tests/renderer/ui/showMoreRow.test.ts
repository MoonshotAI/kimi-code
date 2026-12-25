// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ShowMoreRow from '../../../src/renderer/ui/components/ui/ShowMoreRow.vue';
import { cleanup, render, screen } from '../features/helpers/dom';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const sfc = readFileSync(resolve(__dirname, '../../../src/renderer/ui/components/ui/ShowMoreRow.vue'), 'utf8');
const quietRow = readFileSync(resolve(__dirname, '../../../src/renderer/ui/components/ui/quiet-row.css'), 'utf8');
const style = `${Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n')}\n${quietRow}`;

function mount(props: Record<string, unknown>, locale: 'en' | 'zh' = 'en') {
  const onToggle = vi.fn();
  const { host } = render(ShowMoreRow, { expanded: false, ...props, onToggle }, { locale });
  const button = host.querySelector<HTMLButtonElement>('button.ui-show-more-row')!;
  return { host, button, onToggle };
}

describe('ShowMoreRow', () => {
  it('renders a collapsed row with a 14px chevron-down, the hidden count and aria-expanded=false', () => {
    const { button } = mount({ count: 3 }, 'zh');
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent?.trim()).toBe('展开更多（3）');
    const icon = button.querySelector<SVGElement>('.ui-show-more-row__icon svg')!;
    expect(icon.getAttribute('data-icon')).toBe('chevron-down');
    expect(icon.getAttribute('width')).toBe('14');
    expect(icon.getAttribute('height')).toBe('14');
  });

  it('renders an expanded row with a chevron-up and the collapse label', () => {
    const zh = mount({ expanded: true, count: 3 }, 'zh');
    expect(zh.button.getAttribute('aria-expanded')).toBe('true');
    expect(zh.button.textContent?.trim()).toBe('收起');
    expect(zh.button.querySelector('.ui-show-more-row__icon svg')?.getAttribute('data-icon')).toBe('chevron-up');

    const en = mount({ expanded: true });
    expect(en.button.textContent?.trim()).toBe('Show less');
  });

  it('falls back to the plain show-more label without a count and lets callers override both labels', () => {
    expect(mount({}).button.textContent?.trim()).toBe('Show more');
    expect(mount({ count: 0 }).button.textContent?.trim()).toBe('Show more (0)');
    expect(mount({ count: 4, expandLabel: 'Load more' }).button.textContent?.trim()).toBe('Load more');
    expect(mount({ expanded: true, collapseLabel: 'Fold' }).button.textContent?.trim()).toBe('Fold');
  });

  it('emits toggle on click and stays silent while disabled', () => {
    const enabled = mount({});
    enabled.button.click();
    expect(enabled.onToggle).toHaveBeenCalledTimes(1);

    const disabled = mount({ disabled: true });
    expect(disabled.button.disabled).toBe(true);
    disabled.button.click();
    expect(disabled.onToggle).not.toHaveBeenCalled();
  });

  it('marks itself busy and swaps the chevron for a spinner while loading without changing its name', () => {
    const { button, onToggle } = mount({ loading: true, expandLabel: 'Load more' });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.ui-show-more-row__icon .ui-spinner')).not.toBeNull();
    expect(button.querySelector('.ui-show-more-row__icon svg[data-icon]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Load more' })).toBe(button);
    button.click();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('draws the top hairline by default and drops it when divided is false', () => {
    expect(mount({}).button.classList.contains('ui-show-more-row--divided')).toBe(true);
    expect(mount({ divided: false }).button.classList.contains('ui-show-more-row--divided')).toBe(false);
  });

  it('sizes the icon column from a number or a raw CSS length, defaulting to 32px', () => {
    const column = (button: HTMLButtonElement) => button.querySelector<HTMLElement>('.ui-show-more-row__icon')!.style.width;
    expect(column(mount({}).button)).toBe('32px');
    expect(column(mount({ iconColumnWidth: 24 }).button)).toBe('24px');
    expect(column(mount({ iconColumnWidth: 'var(--sb-gutter)' }).button)).toBe('var(--sb-gutter)');
  });

  it('follows the 07c list row spec: 44px row, 0.5px hairline, 14/20 secondary text, F1 hover with radius 8 and a focus ring', () => {
    expect(sfc).toContain('ui-quiet-row');
    expect(style).toMatch(/\.ui-show-more-row\s*\{[^}]*height:\s*44px;[^}]*border-radius:\s*var\(--radius-md\);/);
    expect(style).toMatch(/\.ui-quiet-row\s*\{[^}]*color:\s*var\(--color-text-muted\);[^}]*font-size:\s*var\(--text-base\);[^}]*line-height:\s*20px;/);
    expect(style).toMatch(/\.ui-show-more-row--divided::before\s*\{[^}]*height:\s*var\(--p-hairline\);[^}]*background:\s*var\(--color-line\);/);
    expect(style).toMatch(/\.ui-quiet-row:hover:not\(:disabled\)\s*\{\s*background:\s*var\(--color-hover\);/);
    expect(style).toMatch(/\.ui-quiet-row:focus-visible\s*\{\s*outline:\s*none;\s*box-shadow:\s*var\(--p-focus-ring\);\s*\}/);
  });
});
