// @vitest-environment jsdom
import { createApp, defineComponent, h, type App, type VNode } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import {
  BlockState,
  ListSectionSkeleton,
  StatusLabel,
  UsageMeter,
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

function segmentWidths(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('[role="progressbar"] span[style]')].map((el) => el.style.width);
}

describe('BlockState', () => {
  it('renders a loading spinner', () => {
    const root = mount(() => h(BlockState, { status: 'loading' }));

    expect(root.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading');
  });

  it('renders the error state and emits retry from the retry button', () => {
    const onRetry = vi.fn();
    const root = mount(() =>
      h(BlockState, {
        status: 'error',
        title: 'Failed to load',
        hint: 'Check your network',
        retryLabel: 'Retry',
        onRetry,
      }),
    );

    expect(root.textContent).toContain('Failed to load');
    expect(root.textContent).toContain('Check your network');
    expect(root.querySelector('svg')?.getAttribute('data-icon')).toBe('alert-triangle');
    const button = root.querySelector('button')!;
    expect(button.textContent).toBe('Retry');
    button.click();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('lets the action slot replace the default retry button', () => {
    const onSignIn = vi.fn();
    const root = mount(() =>
      h(BlockState, { status: 'error', title: 'Signed out' }, {
        action: () => h('button', { type: 'button', onClick: onSignIn }, 'Sign in'),
      }),
    );

    const button = root.querySelector('button')!;
    expect(button.textContent).toBe('Sign in');
    button.click();
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('renders the empty state copy', () => {
    const root = mount(() => h(BlockState, { status: 'empty', title: 'No usage data' }));

    expect(root.textContent).toBe('No usage data');
  });
});

describe('ListSectionSkeleton', () => {
  it.each([1, 2, 3, 4, 5] as const)('renders %i skeleton rows under a status region', (rows) => {
    const root = mount(() => h(ListSectionSkeleton, { rows }));

    expect(root.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading');
    expect(root.querySelectorAll('.list-skeleton__row')).toHaveLength(rows);
  });
});

describe('StatusLabel', () => {
  it.each([
    ['failed', 'exclamation'],
    ['attention', 'alert-triangle'],
    ['passed', 'check'],
  ] as const)('renders %s with its icon and label', (status, icon) => {
    const root = mount(() => h(StatusLabel, { status, label: 'Connection failed' }));

    expect(root.textContent).toBe('Connection failed');
    expect(root.querySelector('svg')?.getAttribute('data-icon')).toBe(icon);
  });

  it.each(['pending', 'error', 'success', 'muted'] as const)('renders %s with a plain dot before the label', (status) => {
    const root = mount(() => h(StatusLabel, { status, label: 'Connection failed' }));

    expect(root.textContent).toBe('Connection failed');
    expect(root.firstElementChild?.firstElementChild?.tagName).toBe('SPAN');
    expect(root.firstElementChild?.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders connecting with a decorative spinner', () => {
    const root = mount(() => h(StatusLabel, { status: 'connecting', label: 'Connecting…' }));

    expect(root.textContent).toBe('Connecting…');
    expect(root.querySelector('[aria-hidden="true"] [role="status"]')?.getAttribute('aria-label')).toBe('Loading');
  });
});

describe('UsageMeter', () => {
  it('renders a single accent fill with progressbar values', () => {
    const root = mount(() => h(UsageMeter, { ratio: 0.42, valueText: 'Used 42%', label: '5-hour limit' }));

    const bar = root.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-label')).toBe('5-hour limit');
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(bar.getAttribute('aria-valuetext')).toBe('Used 42%');
    expect(root.textContent).toContain('Used 42%');
    expect(segmentWidths(root)).toEqual(['42%']);
  });

  it('clamps a single ratio above 100%', () => {
    const root = mount(() => h(UsageMeter, { ratio: 1.4, valueText: 'Used 100%' }));

    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('100');
    expect(segmentWidths(root)).toEqual(['100%']);
  });

  it('splits the track by segment ratio and lists the legend', () => {
    const root = mount(() =>
      h(UsageMeter, {
        segments: [
          { label: 'Kimi', ratio: 0.4, tone: 'primary' },
          { label: 'Code', ratio: 0.2, tone: 'accent' },
        ],
        valueText: 'Used 60%',
      }),
    );

    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('60');
    expect(segmentWidths(root)).toEqual(['40%', '20%']);
    expect(root.textContent).toContain('Kimi');
    expect(root.textContent).toContain('Code');
  });

  it('normalizes split segments whose ratios add up past 100%', () => {
    const root = mount(() =>
      h(UsageMeter, {
        segments: [
          { label: 'Kimi', ratio: 0.9, tone: 'primary' },
          { label: 'Code', ratio: 0.6, tone: 'accent' },
        ],
        valueText: 'Used 100%',
      }),
    );

    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('100');
    expect(segmentWidths(root)).toEqual(['60%', '40%']);
  });

  it('gives a zero-ratio segment no track width while keeping it in the legend', () => {
    const root = mount(() =>
      h(UsageMeter, {
        segments: [
          { label: 'Kimi', ratio: 0.25, tone: 'primary', tooltip: 'Kimi 25%' },
          { label: 'Code', ratio: 0, tone: 'accent' },
        ],
        valueText: 'Used 25%',
      }),
    );

    expect(segmentWidths(root)).toEqual(['25%']);
    expect(root.textContent).toContain('Code');
  });
});
