// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App, type VNode } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import IconButton from '../../src/renderer/ui/components/ui/IconButton.vue';
import {
  BackLink,
  ExpandToggle,
  InlineNotice,
  SettingsRow,
  SettingsSection,
} from '../../src/renderer/features/settings/ui';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

function mount(render: () => VNode): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) =>
    defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }),
  );
  app.mount(host);
  return host;
}

describe('SettingsRow', () => {
  it('renders the label, description, lead and trail slots', () => {
    const root = mount(() =>
      h(
        SettingsRow,
        { variant: 'two-line', label: 'Debug mode', description: 'Record REST requests' },
        {
          lead: () => h('span', { 'data-lead': '' }, 'L'),
          trail: () => h('button', { type: 'button' }, 'Toggle'),
        },
      ),
    );

    expect(root.textContent).toContain('Debug mode');
    expect(root.textContent).toContain('Record REST requests');
    expect(root.querySelector('[data-lead]')?.textContent).toBe('L');
    expect(root.querySelector('button')?.textContent).toBe('Toggle');
  });

  it('shows only the description with a warning icon in the notice variant', () => {
    const root = mount(() =>
      h(SettingsRow, { variant: 'notice', label: 'Hidden title', description: 'Power setting changed' }),
    );

    expect(root.textContent).toBe('Power setting changed');
    expect(root.querySelector('svg')?.getAttribute('data-icon')).toBe('alert-triangle');
  });

  it.each([
    ['two-line-warning', 'alert-triangle'],
    ['two-line-error', 'exclamation'],
  ] as const)('keeps the label and picks the %s icon', (variant, icon) => {
    const root = mount(() => h(SettingsRow, { variant, label: 'Screenshot', description: 'Unavailable' }));

    expect(root.textContent).toContain('Screenshot');
    expect(root.textContent).toContain('Unavailable');
    expect(root.querySelector('svg')?.getAttribute('data-icon')).toBe(icon);
  });

  it('activates an interactive row from the keyboard and marks it disabled', async () => {
    const onClick = vi.fn();
    const disabled = ref(false);
    const root = mount(() =>
      h(SettingsRow, { interactive: true, disabled: disabled.value, onClick }, () => h('span', 'Anthropic')),
    );

    const row = root.querySelector<HTMLElement>('[role="button"]')!;
    expect(row.tabIndex).toBe(0);
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(onClick).toHaveBeenCalledTimes(2);

    disabled.value = true;
    await nextTick();
    expect(root.querySelector('[aria-disabled="true"]')?.textContent).toBe('Anthropic');
  });
});

describe('SettingsSection', () => {
  it('renders the title, description, action slot and every child row', () => {
    const root = mount(() =>
      h(
        SettingsSection,
        { title: 'Quota reset', description: '2 cards available' },
        {
          action: () => h('button', { type: 'button' }, 'History'),
          default: () => [h('div', 'Row A'), h('div', 'Row B'), h('div', 'Row C')],
        },
      ),
    );

    expect(root.querySelector('h3')?.textContent).toBe('Quota reset');
    expect(root.textContent).toContain('2 cards available');
    expect(root.querySelector('header button')?.textContent).toBe('History');
    const rows = [...root.querySelectorAll('section > div > div')].map((row) => row.textContent);
    expect(rows).toEqual(['Row A', 'Row B', 'Row C']);
  });
});

describe('InlineNotice', () => {
  it.each([
    ['warning', 'alert-triangle'],
    ['error', 'exclamation'],
  ] as const)('renders the %s tone as a status message with its icon', (tone, icon) => {
    const root = mount(() => h(InlineNotice, { tone }, () => 'Connection status unavailable'));

    const notice = root.querySelector('[role="status"]')!;
    expect(notice.textContent).toBe('Connection status unavailable');
    expect(notice.querySelector('svg')?.getAttribute('data-icon')).toBe(icon);
  });

  it('renders the action slot and forwards its clicks', () => {
    const onRetry = vi.fn();
    const root = mount(() =>
      h(
        InlineNotice,
        { tone: 'error', divided: true },
        {
          default: () => 'Failed to load remote control status',
          action: () => h('button', { type: 'button', onClick: onRetry }, 'Retry'),
        },
      ),
    );

    const button = root.querySelector<HTMLButtonElement>('[role="status"] button')!;
    expect(button.textContent).toBe('Retry');
    button.click();
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('ExpandToggle', () => {
  it('switches between the down and up chevrons as it toggles', async () => {
    const expanded = ref(false);
    const updates: boolean[] = [];
    const root = mount(() =>
      h(ExpandToggle, {
        expanded: expanded.value,
        label: expanded.value ? 'Collapse' : 'Expand all',
        'onUpdate:expanded': (next: boolean) => {
          updates.push(next);
          expanded.value = next;
        },
      }),
    );

    const button = root.querySelector('button')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toBe('Expand all');
    expect(button.querySelector('svg')?.getAttribute('data-icon')).toBe('chevron-down');

    button.click();
    await nextTick();
    expect(updates).toEqual([true]);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toBe('Collapse');
    expect(button.querySelector('svg')?.getAttribute('data-icon')).toBe('chevron-up');

    button.click();
    await nextTick();
    expect(updates).toEqual([true, false]);
    expect(button.querySelector('svg')?.getAttribute('data-icon')).toBe('chevron-down');
  });

  it('ignores clicks while disabled', () => {
    const updates: boolean[] = [];
    const root = mount(() =>
      h(ExpandToggle, {
        expanded: false,
        label: 'Expand all',
        disabled: true,
        'onUpdate:expanded': (next: boolean) => updates.push(next),
      }),
    );

    const button = root.querySelector('button')!;
    expect(button.disabled).toBe(true);
    button.click();
    expect(updates).toEqual([]);
  });
});

describe('BackLink', () => {
  it('renders a back button with a left chevron', () => {
    const onClick = vi.fn();
    const root = mount(() => h(BackLink, { label: 'Model providers', onClick }));

    const button = root.querySelector('button')!;
    expect(button.type).toBe('button');
    expect(button.textContent).toBe('Model providers');
    expect(button.querySelector('svg')?.getAttribute('data-icon')).toBe('chevron-left');
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('IconButton inline size', () => {
  it('fires clicks when enabled and stays inert when disabled', async () => {
    const onClick = vi.fn();
    const disabled = ref(false);
    const root = mount(() =>
      h(IconButton, { size: 'inline', label: 'Edit provider ID', disabled: disabled.value, onClick }, () => h('svg')),
    );

    const button = root.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Edit provider ID');
    button.click();
    expect(onClick).toHaveBeenCalledOnce();

    disabled.value = true;
    await nextTick();
    expect(button.disabled).toBe(true);
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('SettingsRow as label', () => {
  it('renders a label element so clicking the row text activates the trailing switch', () => {
    const onToggle = vi.fn();
    const root = mount(() =>
      h(
        SettingsRow,
        { as: 'label', variant: 'two-line', label: 'Notifications', description: 'Send a system notification' },
        {
          trail: () =>
            h('button', { type: 'button', role: 'switch', 'aria-checked': 'false', onClick: onToggle }),
        },
      ),
    );

    const row = root.querySelector('label.settings-row')!;
    expect(row).not.toBeNull();
    expect(row.getAttribute('role')).toBeNull();
    (root.querySelector('.settings-row__title') as HTMLElement).click();
    expect(onToggle).toHaveBeenCalledOnce();
  });
});
