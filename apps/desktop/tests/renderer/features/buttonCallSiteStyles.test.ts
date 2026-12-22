// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import ContextSummaryBody from '../../../src/renderer/features/composer/ContextSummaryBody.vue';

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

describe('button call-site guards', () => {
  it.each([
    ['dock-card.css', '../../../src/renderer/features/lib/dock-card.css'],
    ['QuestionCard.vue', '../../../src/renderer/features/chat/QuestionCard.vue'],
  ])('keeps the 44px coarse-pointer minimum after the narrow-container rule in %s', (_name, path) => {
    const source = readSource(path);
    const coarseIdx = source.lastIndexOf('@media (pointer: coarse)');
    const containerIdx = source.lastIndexOf('@container (max-width: 640px)');
    expect(coarseIdx).toBeGreaterThan(-1);
    expect(containerIdx).toBeGreaterThan(-1);
    expect(source.slice(coarseIdx)).toMatch(/\.ui-button[^{]*\{[^}]*min-height:\s*44px;/);
    expect(coarseIdx).toBeGreaterThan(containerIdx);
  });

  it('keeps the compacting caption beside an in-flow spinner instead of Button absolute loading', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app: App = createApp({
      render: () => h(ContextSummaryBody, { snapshot: null, canCompact: true, compactPhase: 'compacting' }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
    app.mount(host);
    try {
      await nextTick();
      const button = host.querySelector<HTMLButtonElement>('.ctx-summary-btn.is-compacting')!;
      expect(button).not.toBeNull();
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-busy')).toBe('true');
      expect(button.classList.contains('is-loading')).toBe(false);
      expect(button.querySelector('.ui-button__content .ui-spinner')).not.toBeNull();
      expect(button.textContent).toContain('正在压缩…');
      const sfc = readSource('../../../src/renderer/features/composer/ContextSummaryBody.vue');
      expect(sfc).not.toMatch(/\.is-compacting\s*:deep\(\.ui-button__content\)\s*\{\s*opacity:\s*1;/);
      expect(sfc).not.toMatch(/\.ctx-summary-btn\.is-(?:queued|compacting)[^{]*\{[^}]*(?:border-color|background|color)\s*:/);
    } finally {
      app.unmount();
      host.remove();
    }
  });
});
