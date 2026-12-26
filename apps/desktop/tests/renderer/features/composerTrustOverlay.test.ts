// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { h, ref } from 'vue';

import { createComposerSnapshot, textToDoc } from '../../../src/renderer/editor/model';
import Composer from '../../../src/renderer/features/composer/Composer.vue';
import { reachableText, settle, useLiveUi } from '../support/liveUi';

const ui = useLiveUi({ locale: 'zh' });

describe('composer while the project trust check is running', () => {
  it('says so over the card, keeps the draft editable but not sendable, and recovers when the check ends', async () => {
    const reason = ref<string | undefined>('正在检查信任状态…');
    const tooltip = ref<string | undefined>('正在确认项目信任状态，完成后即可发送');
    const submits: unknown[] = [];
    let composer!: InstanceType<typeof Composer>;
    await ui.openNewChat();
    const { host, screen } = await ui.mount(() => h(Composer, {
      ref: (value: unknown) => { if (value !== null) composer = value as InstanceType<typeof Composer>; },
      sessionSubmitBlockedReason: reason.value,
      sessionSubmitBlockedTooltip: tooltip.value,
      onSubmit: (payload: unknown) => submits.push(payload),
    }));

    const notice = screen.getByRole('status', { name: '正在确认项目信任状态，完成后即可发送' });
    expect(notice.textContent).toBe('正在检查信任状态…');
    expect(notice.querySelector('svg, [role="progressbar"], .ui-spinner')).not.toBeNull();
    expect(screen.queryByText('正在检查信任状态…')).not.toBeNull();

    const input = screen.getByRole('combobox', { name: '消息输入框' });
    const model = screen.getByRole('button', { name: /kimi-k3/ });
    expect(input.closest('[inert]:not([inert="false"])')).toBeNull();
    expect(model.closest('[inert]:not([inert="false"])')).not.toBeNull();
    expect(reachableText(host)).not.toContain('kimi-k3');

    composer.loadForEdit('等待期间继续写的草稿', createComposerSnapshot(textToDoc('等待期间继续写的草稿'), [], []));
    await settle();
    const send = screen.getByRole('button', { name: '发送 ↵' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(submits).toEqual([]);
    expect(input.textContent).toBe('等待期间继续写的草稿');

    reason.value = undefined;
    tooltip.value = undefined;
    await vi.waitFor(() => expect(screen.queryByRole('status', { name: '正在确认项目信任状态，完成后即可发送' })).toBeNull(), { timeout: 500 });
    expect(model.closest('[inert]:not([inert="false"])')).toBeNull();
    expect(reachableText(host)).toContain('kimi-k3');
    expect(send.disabled).toBe(false);
    expect(input.textContent).toBe('等待期间继续写的草稿');

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(submits).toHaveLength(1);
  });
});
