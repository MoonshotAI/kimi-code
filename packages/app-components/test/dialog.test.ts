// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';

import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { Dialog } from '@moonshot-ai/app-ui';
import ConfirmDialogHost from '../src/dialogs/ConfirmDialogHost.vue';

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
});
