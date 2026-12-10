// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, onMounted, reactive, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { Dialog, IconResolverKey, Menu } from '@moonshot-ai/app-ui';

import PreviewChatOverlay from '../../src/renderer/components/chat/PreviewChatOverlay.vue';

let app: App | undefined;
let container: HTMLDivElement;
let previewHost: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  previewHost = document.createElement('div');
  document.body.append(container, previewHost);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

function mountOverlay(active = true) {
  const props = reactive({
    active, host: previewHost as HTMLElement | null, attention: false, working: false, composerPopupOpen: false,
    hasMessages: false, label: '继续聊天', title: '与 Kimi 对话', collapseLabel: '收起聊天', attentionLabel: '等你处理',
  });
  const exposed = ref<{ reveal(): void } | null>(null);
  const draft = ref('');
  const menuOpen = ref(false);
  const dialogOpen = ref(false);
  const mounted = vi.fn();
  const expanded = vi.fn();
  const Draft = defineComponent({
    setup() {
      onMounted(mounted);
      return () => [
        h('textarea', {
          'aria-label': '草稿', value: draft.value,
          onInput: (event: Event) => { draft.value = (event.target as HTMLTextAreaElement).value; },
        }),
        menuOpen.value ? h(Menu, {}, () => '菜单') : null,
        h(Dialog, { open: dialogOpen.value, title: '设置', focusOnOpen: false }, () => '设置内容'),
      ];
    },
  });
  app = createApp({ setup: () => () => h(PreviewChatOverlay, { ...props, ref: exposed, onExpand: expanded }, () => h(Draft)) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(container);
  return { props, exposed, draft, mounted, expanded, menuOpen, dialogOpen };
}

function launcher(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('button[aria-label="继续聊天"]')!;
}

function collapseButton(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('button[aria-label="收起聊天"]')!;
}

function editor(): HTMLTextAreaElement {
  return document.querySelector<HTMLTextAreaElement>('textarea[aria-label="草稿"]')!;
}

function region(): HTMLElement {
  return document.querySelector<HTMLElement>('[role="region"][aria-label="与 Kimi 对话"]')!;
}

function escape(options: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options });
  editor().dispatchEvent(event);
  return event;
}

describe('PreviewChatOverlay', () => {
  it('keeps the same draft and history when the preview host moves to a native child document', async () => {
    const state = mountOverlay();
    await nextTick();
    launcher().click();
    await nextTick();
    const originalEditor = editor();
    originalEditor.value = '继续修改当前页面';
    originalEditor.dispatchEvent(new Event('input', { bubbles: true }));
    const child = document.createElement('iframe');
    document.body.append(child);
    const childHost = child.contentDocument!.createElement('div');
    child.contentDocument!.body.append(childHost);
    state.props.host = childHost;
    await nextTick();
    expect(childHost.querySelector('textarea')).toBe(originalEditor);
    expect(originalEditor.ownerDocument).toBe(child.contentDocument);
    expect(originalEditor.value).toBe('继续修改当前页面');
    expect(childHost.querySelector('[data-preview-chat-open="true"]')).not.toBeNull();
    originalEditor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(childHost.querySelector('[data-preview-chat-open="true"]')).toBeNull();
    expect(child.contentDocument!.activeElement).toBe(childHost.querySelector('button[aria-label="继续聊天"]'));
    state.props.host = previewHost;
    await nextTick();
    expect(editor()).toBe(originalEditor);
    expect(editor().value).toBe('继续修改当前页面');
    expect(state.mounted).toHaveBeenCalledTimes(1);
  });

  it('keeps the chat and draft mounted through preview activation, collapse, and file-host changes', async () => {
    const state = mountOverlay(false);
    await nextTick();
    expect(container.querySelector('textarea')).toBe(editor());
    expect(container.querySelector('.preview-chat-overlay')).toBeNull();
    editor().value = '已有草稿';
    editor().dispatchEvent(new Event('input', { bubbles: true }));
    state.props.active = true;
    await nextTick();
    expect(previewHost.querySelector('textarea')).toBe(editor());
    expect(region().style.display).toBe('none');
    expect(launcher().getAttribute('aria-expanded')).toBe('false');
    expect(launcher().getAttribute('aria-controls')).toBe(region().id);

    launcher().click();
    await nextTick();
    expect(region().style.display).not.toBe('none');
    expect(region().dataset.previewChatOpen).toBe('true');
    expect(editor().value).toBe('已有草稿');
    expect(state.expanded).toHaveBeenCalledTimes(1);
    editor().value = '保留这份草稿';
    editor().dispatchEvent(new Event('input', { bubbles: true }));
    collapseButton().click();
    await nextTick();
    expect(region().style.display).toBe('none');
    expect(document.activeElement).toBe(launcher());

    state.exposed.value!.reveal();
    state.exposed.value!.reveal();
    await nextTick();
    expect(state.expanded).toHaveBeenCalledTimes(1);
    const otherHost = document.createElement('div');
    document.body.append(otherHost);
    state.props.host = otherHost;
    state.props.hasMessages = true;
    await nextTick();
    expect(otherHost.querySelector('textarea')).toBe(editor());
    expect(region().style.display).not.toBe('none');
    expect(editor().value).toBe('保留这份草稿');
    expect(state.mounted).toHaveBeenCalledTimes(1);

    state.props.active = false;
    await nextTick();
    expect(container.querySelector('textarea')).toBe(editor());
    state.props.active = true;
    await nextTick();
    expect(region().style.display).toBe('none');
    expect(editor().value).toBe('保留这份草稿');
    expect(state.mounted).toHaveBeenCalledTimes(1);
  });

  it('keeps pending cards visible while leaving Escape to their own shortcut handlers', async () => {
    const state = mountOverlay();
    state.draft.value = '等待处理时保留';
    state.props.attention = true;
    await nextTick();
    expect(region().style.display).not.toBe('none');
    expect(region().querySelector('[role="status"]')?.textContent).toBe('等你处理');
    expect(collapseButton().disabled).toBe(true);
    collapseButton().click();
    const pendingCardEscape = vi.fn();
    document.addEventListener('keydown', pendingCardEscape);
    try {
      expect(escape().defaultPrevented).toBe(false);
      expect(pendingCardEscape).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', pendingCardEscape);
    }
    await nextTick();
    expect(region().style.display).not.toBe('none');
    expect(editor().value).toBe('等待处理时保留');
    expect(state.expanded).not.toHaveBeenCalled();
    state.props.attention = false;
    await nextTick();
    expect(collapseButton().disabled).toBe(false);
    collapseButton().click();
    await nextTick();
    expect(region().style.display).toBe('none');
    expect(state.mounted).toHaveBeenCalledTimes(1);
  });

  it('collapses on an owned Escape and restores launcher focus without forwarding the event', async () => {
    const state = mountOverlay();
    state.exposed.value!.reveal();
    await nextTick();
    editor().focus();
    const parentEscape = vi.fn();
    document.addEventListener('keydown', parentEscape);
    try {
      expect(escape().defaultPrevented).toBe(true);
      await nextTick();
      expect(region().style.display).toBe('none');
      expect(document.activeElement).toBe(launcher());
      expect(parentEscape).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', parentEscape);
    }
  });

  it('leaves Escape to IME, nested menus, dialogs, and events already handled by the editor', async () => {
    const state = mountOverlay();
    state.exposed.value!.reveal();
    await nextTick();
    expect(escape({ isComposing: true }).defaultPrevented).toBe(false);
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    handled.preventDefault();
    editor().dispatchEvent(handled);
    await nextTick();
    expect(region().style.display).not.toBe('none');
    state.menuOpen.value = true;
    await nextTick();
    expect(escape().defaultPrevented).toBe(false);
    expect(region().style.display).not.toBe('none');
    state.menuOpen.value = false;
    state.props.composerPopupOpen = true;
    await nextTick();
    expect(escape().defaultPrevented).toBe(false);
    expect(region().style.display).not.toBe('none');
    state.props.composerPopupOpen = false;
    state.dialogOpen.value = true;
    await nextTick();
    escape();
    await nextTick();
    expect(region().style.display).not.toBe('none');
    expect(state.mounted).toHaveBeenCalledTimes(1);
  });

  it('shows activity while collapsed and keeps the slot mounted before its preview host is available', async () => {
    const state = mountOverlay(false);
    state.props.host = null;
    state.props.active = true;
    state.props.working = true;
    await nextTick();
    expect(container.querySelector('textarea')).toBe(editor());
    expect(launcher().querySelector('.ui-spinner')).not.toBeNull();
    expect(launcher().getAttribute('aria-busy')).toBe('true');
    state.props.host = previewHost;
    await nextTick();
    expect(previewHost.querySelector('textarea')).toBe(editor());
    expect(state.mounted).toHaveBeenCalledTimes(1);
  });
});
