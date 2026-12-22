// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';

import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { Dialog } from '../../../src/renderer/ui';
import ConfirmDialog from '../../../src/renderer/features/dialogs/ConfirmDialog.vue';
import ConfirmDialogHost from '../../../src/renderer/features/dialogs/ConfirmDialogHost.vue';

describe('Dialog', () => {
  it('forwards Escape to outer handlers when requested', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const outerKeydown = vi.fn();
    document.addEventListener('keydown', outerKeydown);
    const app = createApp({
      render: () => h(Dialog, { open: true, title: 'Settings', closeOnEsc: false, forwardEsc: true }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    try {
      await nextTick();
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.querySelector<HTMLElement>('.ui-dialog')!.dispatchEvent(event);

      expect(outerKeydown).toHaveBeenCalledOnce();
      expect(event.defaultPrevented).toBe(false);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      app.unmount();
      host.remove();
      document.removeEventListener('keydown', outerKeydown);
      document.body.innerHTML = '';
    }
  });
});

describe('ConfirmDialogHost', () => {
  it('reports the checkbox state the user leaves when confirming', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({ render: () => h(ConfirmDialogHost) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    const { confirmWithCheckbox, settle } = useConfirmDialog();
    try {
      const answer = confirmWithCheckbox({
        title: 'Restart?',
        confirmLabel: 'Restart',
        checkbox: { label: 'Continue these sessions after restart', checked: true },
      });
      await nextTick();
      const input = document.querySelector<HTMLInputElement>('.confirm-dialog__checkbox input[type="checkbox"]')!;
      expect(input.checked).toBe(true);
      expect(document.querySelector('.confirm-dialog__checkbox')?.textContent).toContain(
        'Continue these sessions after restart',
      );

      input.click();
      await nextTick();
      expect(input.checked).toBe(false);
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === 'Restart')!
        .click();

      await expect(answer).resolves.toEqual({ confirmed: true, checked: false });
    } finally {
      settle(false);
      app.unmount();
      host.remove();
      document.body.innerHTML = '';
    }
  });

  it('leaves a confirm open when Enter comes from the message input that opened it, and confirms on Enter elsewhere', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const composer = document.createElement('div');
    composer.setAttribute('contenteditable', 'true');
    document.body.append(composer);
    const app = createApp({ render: () => h(ConfirmDialogHost) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    const { confirm, isConfirmOpen, settle } = useConfirmDialog();
    try {
      const answer = confirm({ title: 'Choose a workspace first', confirmLabel: 'New project', variant: 'primary' });
      await nextTick();

      composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await nextTick();
      expect(isConfirmOpen.value).toBe(true);

      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await expect(answer).resolves.toBe(true);
    } finally {
      settle(false);
      app.unmount();
      host.remove();
      document.body.innerHTML = '';
    }
  });

  it('hides the cancel button for single-button notices and reports the close reason', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({ render: () => h(ConfirmDialogHost) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    const { confirmWithReason, settle } = useConfirmDialog();
    try {
      const answer = confirmWithReason({
        title: 'Kimi Code CLI 新建的会话默认不在桌面端显示',
        message: '说明正文',
        confirmLabel: '我知道了',
        variant: 'primary',
        hideCancel: true,
      });
      await nextTick();
      expect(document.querySelector('.confirm-dialog__cancel')).toBeNull();
      const confirmButton = document.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!;
      expect(confirmButton.textContent?.trim()).toBe('我知道了');

      confirmButton.click();
      await expect(answer).resolves.toEqual({ confirmed: true, reason: 'confirm' });
    } finally {
      settle(false);
      app.unmount();
      host.remove();
      document.body.innerHTML = '';
    }
  });

  it('renders structured message blocks as semantic list items without literal bullets', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({ render: () => h(ConfirmDialogHost) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    const { confirmWithCheckbox, settle } = useConfirmDialog();
    try {
      const answer = confirmWithCheckbox({
        title: '重启并更新 Kimi Code？',
        blocks: [
          { type: 'text', text: '以下会话正在进行，重启会中断它们：' },
          { type: 'list', items: ['Fix login bug', 'Write tests'], more: '以及其他 2 个会话' },
          { type: 'text', text: '远程控制正在运行，重启会中断远程控制' },
        ],
        confirmLabel: '重启并更新',
        cancelLabel: '取消',
        variant: 'primary',
        checkbox: { label: '重启后继续这些会话', checked: true },
      });
      await nextTick();

      const items = [...document.querySelectorAll('.confirm-dialog__list > li')].map((el) => el.textContent?.trim());
      expect(items).toEqual(['Fix login bug', 'Write tests']);
      expect(items.every((text) => !text?.includes('•'))).toBe(true);
      expect(document.querySelector('.confirm-dialog__list-more')?.textContent?.trim()).toBe('以及其他 2 个会话');
      const paragraphs = [...document.querySelectorAll('.confirm-dialog__blocks > .confirm-dialog__message')].map((el) =>
        el.textContent?.trim(),
      );
      expect(paragraphs).toEqual([
        '以下会话正在进行，重启会中断它们：',
        '远程控制正在运行，重启会中断远程控制',
      ]);

      settle(false);
      await expect(answer).resolves.toEqual({ confirmed: false, checked: true });
    } finally {
      settle(false);
      app.unmount();
      host.remove();
      document.body.innerHTML = '';
    }
  });

  it('only confirms the topmost dialog when Enter is pressed with stacked confirmations', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const topOpen = ref(true);
    const onDeleteConfirm = vi.fn();
    const onRestartConfirm = vi.fn();
    const app = createApp({
      render: () => [
        h(ConfirmDialog, {
          open: true,
          title: 'Delete worktree?',
          confirmLabel: 'Delete',
          onConfirm: onDeleteConfirm,
        }),
        topOpen.value
          ? h(ConfirmDialog, {
              open: true,
              title: 'Restart Kimi Code?',
              confirmLabel: 'Restart',
              variant: 'primary',
              onConfirm: onRestartConfirm,
              'onUpdate:open': (value: boolean) => {
                topOpen.value = value;
              },
            })
          : null,
      ],
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    try {
      await nextTick();
      await nextTick();
      const panels = [...document.querySelectorAll<HTMLElement>('.ui-dialog')];
      expect(panels).toHaveLength(2);
      panels[1]!.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      expect(onRestartConfirm).toHaveBeenCalledOnce();
      expect(onDeleteConfirm).not.toHaveBeenCalled();

      topOpen.value = false;
      await nextTick();
      panels[0]!.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      expect(onDeleteConfirm).toHaveBeenCalledOnce();
    } finally {
      app.unmount();
      host.remove();
      document.body.innerHTML = '';
    }
  });
});
