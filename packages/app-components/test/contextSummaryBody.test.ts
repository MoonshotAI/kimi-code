// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type { SessionContextSummary } from '@moonshot-ai/app-core/api';
import ContextSummaryBody from '../src/composer/ContextSummaryBody.vue';

function extractStyles(relativePath: string): string {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  return [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');
}

function summary(used: number, system: number, tool: number): SessionContextSummary {
  return {
    session_id: 's1',
    agent_id: 'main',
    captured_at: 1000,
    tokens: { used, max: 1000000 },
    groups: [
      { role: 'system', count: 1, tokens: system },
      { role: 'tool', count: 2, tokens: tool },
    ],
  };
}

let app: App | undefined;
let styleEl: HTMLStyleElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  styleEl?.remove();
  styleEl = undefined;
  document.body.innerHTML = '';
});

describe('ContextSummaryBody background refresh', () => {
  it('keeps the visible summary at full opacity while refreshing and transitions bar widths', async () => {
    styleEl = document.createElement('style');
    styleEl.textContent = [
      ':root { --duration-fast: 150ms; --ease-out: ease-out; }',
      extractStyles('../src/composer/ContextSummaryBody.vue'),
      extractStyles('../src/composer/ContextComposition.vue'),
    ].join('\n');
    document.head.append(styleEl);

    const props = reactive({
      snapshot: summary(500000, 250000, 250000) as SessionContextSummary | null,
      loading: false,
    });
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(ContextSummaryBody, props) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();

    const body = host.querySelector<HTMLElement>('.ctx-summary-body')!;
    const idleOpacity = getComputedStyle(body).opacity;
    expect(host.querySelector('.ctx-usage-headline')?.textContent).toBe('50% 已用');

    props.loading = true;
    await nextTick();

    expect(host.querySelector('.ctx-summary-body')).toBe(body);
    expect(host.querySelector('.ctx-summary-loading')).toBeNull();
    expect(host.querySelector('.ctx-empty-text')).toBeNull();
    expect(getComputedStyle(body).opacity).toBe(idleOpacity);
    expect(Number(getComputedStyle(body).opacity || '1')).toBe(1);

    const systemSeg = host.querySelector<HTMLElement>('[data-context-role="system"]')!;
    expect(getComputedStyle(systemSeg).transition).toContain('width');

    props.snapshot = summary(600000, 200000, 400000);
    props.loading = false;
    await nextTick();

    expect(host.querySelector('.ctx-summary-body')).toBe(body);
    expect(host.querySelector('.ctx-usage-headline')?.textContent).toBe('60% 已用');
    expect(host.querySelector<HTMLElement>('[data-context-role="system"]')).toBe(systemSeg);
    const widths = [...host.querySelectorAll<HTMLElement>('.ctx-composition-seg')].map((seg) => Number.parseFloat(seg.style.width));
    expect(widths[0]).toBeCloseTo(20, 5);
    expect(widths[1]).toBeCloseTo(40, 5);
  });
});
