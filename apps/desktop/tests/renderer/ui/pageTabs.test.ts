// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import PageTabs from '../../../src/renderer/ui/components/ui/PageTabs.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

type Item = { value: string; label: string; disabled?: boolean };

const ITEMS: Item[] = [
  { value: 'marketplace', label: 'Marketplace' },
  { value: 'team', label: 'Team Catalog' },
  { value: 'installed', label: 'Installed' },
];

function mount(initial: string, items: Item[] = ITEMS) {
  const value = ref(initial);
  const updates: string[] = [];
  const changes: string[] = [];
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(PageTabs, {
        modelValue: value.value,
        items,
        ariaLabel: 'Extensions',
        'onUpdate:modelValue': (next: string) => {
          updates.push(next);
          value.value = next;
        },
        onChange: (next: string) => changes.push(next),
      }),
  });
  app.mount(host);
  const root = host;
  const tabs = () => [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  return { value, updates, changes, tabs, root };
}

function key(el: HTMLElement, name: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
}

function sfcStyle(relativePath: string): string {
  const sfc = readFileSync(resolve(__dirname, relativePath), 'utf8');
  return Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n');
}

const style = sfcStyle('../../../src/renderer/ui/components/ui/PageTabs.vue');
const extensionsStyle = sfcStyle('../../../src/renderer/features/plugins/ExtensionsView.vue');

describe('PageTabs', () => {
  it('renders a labelled tablist with one selected, focusable tab', () => {
    const { root, tabs } = mount('team');
    expect(root.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Extensions');
    expect(tabs().map((tab) => tab.textContent?.trim())).toEqual(['Marketplace', 'Team Catalog', 'Installed']);
    expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(tabs().map((tab) => tab.classList.contains('is-on'))).toEqual([false, true, false]);
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('makes the first enabled tab focusable when nothing is selected', () => {
    const { tabs } = mount('missing');
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
  });

  it('emits update:modelValue and change on click, and stays silent on the selected tab', async () => {
    const { tabs, updates, changes } = mount('marketplace');
    tabs()[2]?.click();
    await nextTick();
    expect(updates).toEqual(['installed']);
    expect(changes).toEqual(['installed']);
    expect(tabs()[2]?.getAttribute('aria-selected')).toBe('true');

    tabs()[2]?.click();
    await nextTick();
    expect(updates).toEqual(['installed']);
    expect(changes).toEqual(['installed']);
  });

  it('moves selection and focus with ArrowLeft/ArrowRight, wrapping at both ends', async () => {
    const { tabs, updates, changes } = mount('marketplace');
    tabs()[0]?.focus();
    key(tabs()[0]!, 'ArrowRight');
    await nextTick();
    await nextTick();
    expect(updates).toEqual(['team']);
    expect(document.activeElement).toBe(tabs()[1]);

    key(tabs()[1]!, 'ArrowRight');
    await nextTick();
    await nextTick();
    key(tabs()[2]!, 'ArrowRight');
    await nextTick();
    await nextTick();
    expect(updates).toEqual(['team', 'installed', 'marketplace']);
    expect(changes).toEqual(['team', 'installed', 'marketplace']);
    expect(document.activeElement).toBe(tabs()[0]);

    key(tabs()[0]!, 'ArrowLeft');
    await nextTick();
    await nextTick();
    expect(updates.at(-1)).toBe('installed');
    expect(document.activeElement).toBe(tabs()[2]);
  });

  it('jumps to the first and last enabled tabs with Home and End', async () => {
    const { tabs, updates } = mount('team');
    tabs()[1]?.focus();
    key(tabs()[1]!, 'End');
    await nextTick();
    await nextTick();
    expect(updates).toEqual(['installed']);
    expect(document.activeElement).toBe(tabs()[2]);

    key(tabs()[2]!, 'Home');
    await nextTick();
    await nextTick();
    expect(updates).toEqual(['installed', 'marketplace']);
    expect(document.activeElement).toBe(tabs()[0]);
  });

  it('keeps a disabled tab unselectable, unfocusable, and skipped by keyboard navigation', async () => {
    const items: Item[] = [
      { value: 'marketplace', label: 'Marketplace' },
      { value: 'team', label: 'Team Catalog', disabled: true },
      { value: 'installed', label: 'Installed' },
    ];
    const { tabs, updates } = mount('marketplace', items);
    expect(tabs()[1]?.disabled).toBe(true);
    expect(tabs()[1]?.classList.contains('is-disabled')).toBe(true);
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);

    tabs()[1]?.click();
    await nextTick();
    expect(updates).toEqual([]);

    tabs()[0]?.focus();
    key(tabs()[0]!, 'ArrowRight');
    await nextTick();
    await nextTick();
    expect(updates).toEqual(['installed']);
    expect(document.activeElement).toBe(tabs()[2]);

    key(tabs()[2]!, 'ArrowLeft');
    await nextTick();
    await nextTick();
    expect(updates).toEqual(['installed', 'marketplace']);
    expect(document.activeElement).toBe(tabs()[0]);

    key(tabs()[0]!, 'End');
    await nextTick();
    expect(updates.at(-1)).toBe('installed');
    key(tabs()[2]!, 'Home');
    await nextTick();
    expect(updates.at(-1)).toBe('marketplace');
  });

  it('moves the tab stop to the first enabled tab when the selected tab is disabled', () => {
    const items: Item[] = [
      { value: 'marketplace', label: 'Marketplace', disabled: true },
      { value: 'team', label: 'Team Catalog' },
      { value: 'installed', label: 'Installed' },
    ];
    const { tabs } = mount('marketplace', items);
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
    expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
  });

  it('matches the 07c PageTab geometry, typography and colors', () => {
    expect(style).toMatch(/\.ui-page-tabs\s*\{[^}]*gap:\s*var\(--space-6\);[^}]*overflow-x:\s*auto;/);
    expect(style).toMatch(
      /\.ui-page-tabs__tab\s*\{[^}]*padding:\s*var\(--space-1\) 0;[^}]*color:\s*var\(--color-text-muted\);[^}]*font-size:\s*var\(--text-lg\);[^}]*font-weight:\s*var\(--weight-medium\);[^}]*line-height:\s*24px;/,
    );
    expect(style).toMatch(
      /\.ui-page-tabs__tab:hover:not\(:disabled\),\s*\.ui-page-tabs__tab\.is-on\s*\{\s*color:\s*var\(--color-text\);\s*\}/,
    );
  });

  it('draws a centered 20×2px pill indicator only on the selected tab', () => {
    expect(style).toMatch(
      /\.ui-page-tabs__tab\.is-on::after\s*\{[^}]*bottom:\s*0;[^}]*left:\s*50%;[^}]*width:\s*20px;[^}]*height:\s*2px;[^}]*border-radius:\s*var\(--radius-full\);[^}]*background:\s*currentColor;[^}]*transform:\s*translateX\(-50%\);/,
    );
    expect(style).not.toMatch(/\.ui-page-tabs__tab:hover[^{]*::after/);
  });

  it('keeps a focus-visible ring with clip room inside the horizontal scroller', () => {
    expect(style).toMatch(/\.ui-page-tabs__tab:focus-visible\s*\{\s*outline:\s*none;\s*box-shadow:\s*var\(--p-focus-ring\);\s*\}/);
    expect(style).toMatch(
      /\.ui-page-tabs\s*\{[^}]*padding:\s*var\(--p-focus-ring-w\);[^}]*margin:\s*calc\(-1 \* var\(--p-focus-ring-w\)\);/,
    );
    expect(extensionsStyle).toContain(':not(:where(.ui-page-tabs__tab)):focus-visible');
  });
});
