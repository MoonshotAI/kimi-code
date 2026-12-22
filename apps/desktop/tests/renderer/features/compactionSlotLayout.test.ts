// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import chatPaneSource from '../../../src/renderer/features/chat/ChatPane.vue?raw';
import workingIndicatorSource from '../../../src/renderer/features/chat/WorkingIndicator.vue?raw';
import LiveCompactionRow from '../../../src/renderer/features/chat/LiveCompactionRow.vue';
import { iconStub } from './helpers/dom';

const styles = document.createElement('style');
let app: App | null = null;
let host: HTMLDivElement;

beforeAll(() => {
  styles.textContent = [chatPaneSource, workingIndicatorSource]
    .flatMap(source => Array.from(source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), match => match[1]))
    .join('\n');
  document.head.append(styles);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('chat status slot layout', () => {
  it('keeps the working indicator and live compaction card in the same 48px centered slot without stretching scheduled compaction', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const compacting = ref(false);
    app = createApp({
      render: () => h('div', { class: 'chat' }, [
        h('div', { class: 'chat-row' }),
        ...(compacting.value
          ? []
          : [h('div', { class: 'sending-placeholder' }, [
              h('span', { class: 'ui-tip' }, [h('div', { class: 'working-indicator idle' }, [h('span', { class: 'wi-face' })])]),
            ])]),
        h(LiveCompactionRow, { compacting: compacting.value }),
      ]),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, iconStub);
    app.mount(host);
    await nextTick();

    const row = host.querySelector<HTMLElement>('.compact-divider--live')!;
    expect(row.classList.contains('compact-divider--compacting')).toBe(false);
    expect(row.querySelector('[data-testid="scheduled-compaction-bar"]')).not.toBeNull();
    expect(getComputedStyle(row).marginTop).toBe('4px');
    expect(getComputedStyle(row).minHeight).not.toBe('48px');

    const placeholder = host.querySelector<HTMLElement>('.sending-placeholder')!;
    const placeholderStyle = getComputedStyle(placeholder);
    expect(placeholderStyle.display).toBe('flex');
    expect(placeholderStyle.alignItems).toBe('center');
    expect(placeholderStyle.minHeight).toBe('48px');
    expect(placeholderStyle.paddingTop).toBe('0px');
    expect(placeholderStyle.paddingBottom).toBe('0px');
    const indicatorRule = Array.from(document.styleSheets)
      .flatMap(sheet => Array.from(sheet.cssRules))
      .find((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === '.sending-placeholder .working-indicator');
    expect(indicatorRule?.style.getPropertyValue('align-self')).toBe('center');

    compacting.value = true;
    await nextTick();

    expect(row.classList.contains('compact-divider--compacting')).toBe(true);
    expect(row.querySelector('[data-testid="live-compaction-bar"]')).not.toBeNull();
    const liveStyle = getComputedStyle(row);
    expect(liveStyle.display).toBe('flex');
    expect(liveStyle.alignItems).toBe('center');
    expect(liveStyle.minHeight).toBe(placeholderStyle.minHeight);
  });
});
