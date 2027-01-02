import { describe, expect, it, vi } from 'vitest';

import { ReverseRpcController } from '#/tui/reverse-rpc/base-controller';

class TestController extends ReverseRpcController<string, string> {
  protected createCancelResponse(reason: string): string {
    return `cancel:${reason}`;
  }
}

describe('ReverseRpcController', () => {
  it('shows a payload, resolves the pending promise on respond, and hides the panel', async () => {
    const controller = new TestController();
    const showPanel = vi.fn();
    const hidePanel = vi.fn();
    controller.setUIHooks({ showPanel, hidePanel });

    const pending = controller.show('payload');
    expect(controller.hasPending()).toBe(true);
    expect(showPanel).toHaveBeenCalledWith('payload');

    controller.respond('approved');

    await expect(pending).resolves.toBe('approved');
    expect(controller.hasPending()).toBe(false);
    expect(hidePanel).toHaveBeenCalledOnce();
  });

  it('queues concurrent show() requests and presents them one at a time', async () => {
    const controller = new TestController();
    const showPanel = vi.fn();
    const hidePanel = vi.fn();
    controller.setUIHooks({ showPanel, hidePanel });

    const first = controller.show('first');
    const second = controller.show('second');
    const third = controller.show('third');

    expect(showPanel).toHaveBeenCalledTimes(1);
    expect(showPanel).toHaveBeenLastCalledWith('first');
    expect(controller.hasPending()).toBe(true);

    controller.respond('answer-first');
    await expect(first).resolves.toBe('answer-first');
    expect(hidePanel).not.toHaveBeenCalled();
    expect(showPanel).toHaveBeenCalledTimes(2);
    expect(showPanel).toHaveBeenLastCalledWith('second');

    controller.respond('answer-second');
    await expect(second).resolves.toBe('answer-second');
    expect(showPanel).toHaveBeenCalledTimes(3);
    expect(showPanel).toHaveBeenLastCalledWith('third');

    controller.respond('answer-third');
    await expect(third).resolves.toBe('answer-third');
    expect(controller.hasPending()).toBe(false);
    expect(hidePanel).toHaveBeenCalledTimes(1);
  });

  it('does not open a panel when the request was withdrawn before delivery', async () => {
    const controller = new TestController();
    const showPanel = vi.fn();
    controller.setUIHooks({ showPanel, hidePanel: vi.fn() });

    await expect(controller.show('first', AbortSignal.abort('answered'))).resolves.toBe('answered');
    expect(showPanel).not.toHaveBeenCalled();
    expect(controller.hasPending()).toBe(false);
  });

  it('withdraws a request that was answered elsewhere, whether it is shown or queued', async () => {
    const controller = new TestController();
    const showPanel = vi.fn();
    const hidePanel = vi.fn();
    controller.setUIHooks({ showPanel, hidePanel });
    const shown = new AbortController();
    const queued = new AbortController();

    const first = controller.show('first', shown.signal);
    const second = controller.show('second', queued.signal);
    const third = controller.show('third');

    queued.abort('elsewhere-second');
    await expect(second).resolves.toBe('elsewhere-second');
    expect(showPanel).toHaveBeenCalledTimes(1);

    shown.abort('elsewhere-first');
    await expect(first).resolves.toBe('elsewhere-first');
    expect(showPanel).toHaveBeenLastCalledWith('third');

    controller.respond('answer-third');
    await expect(third).resolves.toBe('answer-third');
    expect(controller.hasPending()).toBe(false);
    expect(hidePanel).toHaveBeenCalledTimes(1);
  });

  it('cancelAll cancels the current request and every queued request', async () => {
    const controller = new TestController();
    const hidePanel = vi.fn();
    controller.setUIHooks({ showPanel: vi.fn(), hidePanel });

    const first = controller.show('first');
    const second = controller.show('second');
    const third = controller.show('third');

    controller.cancelAll('shutdown');

    await expect(first).resolves.toBe('cancel:shutdown');
    await expect(second).resolves.toBe('cancel:shutdown');
    await expect(third).resolves.toBe('cancel:shutdown');
    expect(controller.hasPending()).toBe(false);
    expect(hidePanel).toHaveBeenCalledTimes(1);
  });
});
