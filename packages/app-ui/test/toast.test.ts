// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, createCommentVNode, h, nextTick, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { Toast, type ToastOptions } from '@moonshot-ai/app-ui';

let app: App | undefined;
let host: HTMLDivElement | undefined;

function mountToast(props: ToastOptions, slot?: () => unknown): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(Toast, props, slot ? { default: slot } : undefined) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
  return host;
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

const sfc = readFileSync(resolve(__dirname, '../src/components/ui/Toast.vue'), 'utf8');
const style = Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join('\n');

describe('Toast card sizing', () => {
  it('shrinks a title-only card to fit its content instead of a fixed card width', async () => {
    const el = mountToast({ variant: 'success', title: '删除成功' });
    await nextTick();

    const card = el.querySelector('.ui-toast')!;
    expect(card.classList.contains('ui-toast--compact')).toBe(true);
    expect(style).toMatch(/\.ui-toast\.ui-toast--compact\s*\{[^}]*align-items:\s*center;[^}]*width:\s*fit-content;[^}]*max-width:\s*min\(360px,\s*100%\);[^}]*padding:\s*6px 8px 6px 12px;/);
    expect(style).toMatch(/\.ui-toast--compact \.ui-toast__close\s*\{\s*margin:\s*0;\s*\}/);
  });

  it('keeps the full card layout when a message, details, copy link, actions, or slot content is present', async () => {
    const cases: Array<{ name: string; props: ToastOptions; slot?: () => unknown }> = [
      { name: 'message', props: { title: '删除失败', message: '服务器正忙' } },
      { name: 'details', props: { title: '配置警告', details: [{ label: '字段', value: 'rules' }] } },
      { name: 'copyLink', props: { title: '分享链接', copyLink: { url: 'https://example.com', label: '复制', copiedLabel: '已复制' } } },
      { name: 'actions', props: { title: '确认操作', actions: [{ label: '重试', onClick: () => {} }] } },
      { name: 'slot', props: { title: '自定义内容' }, slot: () => h('div', '额外说明') },
    ];

    for (const item of cases) {
      const el = mountToast(item.props, item.slot);
      await nextTick();
      expect(el.querySelector('.ui-toast')?.classList.contains('ui-toast--compact'), item.name).toBe(false);
      app?.unmount();
    }
  });

  it('treats an empty or comment-only default slot as title-only', async () => {
    const el = mountToast({ title: '已保存' }, () => ['', '   ', createCommentVNode()]);
    await nextTick();
    expect(el.querySelector('.ui-toast')?.classList.contains('ui-toast--compact')).toBe(true);
  });

  it('keeps the bar layout on its own element without the compact card modifier', async () => {
    const el = mountToast({ layout: 'bar', title: '已撤销' });
    await nextTick();
    expect(el.querySelector('.ui-toast')).toBeNull();
    expect(el.querySelector('.ui-toast-bar')).not.toBeNull();
  });
});
