// @vitest-environment jsdom
import { createApp, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useToastTimer, type ToastTimer } from '../src/components/ui/useToastTimer';

let app: App | null = null;

function createTimer(duration: number, onExpire: () => void): ToastTimer {
  let timer!: ToastTimer;
  app = createApp({
    setup() {
      timer = useToastTimer({ duration: () => duration, onExpire });
      return () => null;
    },
  });
  app.mount(document.createElement('div'));
  return timer;
}

afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
});

describe('useToastTimer', () => {
  it('expires after the duration', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    createTimer(1000, onExpire);
    vi.advanceTimersByTime(999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('pauses and resumes with the remaining time', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = createTimer(1000, onExpire);
    vi.advanceTimersByTime(400);
    timer.pause();
    vi.advanceTimersByTime(5000);
    expect(onExpire).not.toHaveBeenCalled();
    timer.resume();
    vi.advanceTimersByTime(599);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('never expires when the duration is zero', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = createTimer(0, onExpire);
    timer.resume();
    vi.advanceTimersByTime(60000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('expires immediately when resumed after the deadline', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = createTimer(1000, onExpire);
    vi.advanceTimersByTime(400);
    vi.setSystemTime(1500);
    timer.pause();
    timer.resume();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('does not expire after dispose', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = createTimer(1000, onExpire);
    timer.dispose();
    vi.advanceTimersByTime(2000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('pauses while the window is blurred and resumes with the remaining time on focus', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    createTimer(1000, onExpire);
    vi.advanceTimersByTime(300);
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(10000);
    expect(onExpire).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(699);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('waits for every hold reason to clear before resuming', () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const timer = createTimer(1000, onExpire);
    vi.advanceTimersByTime(500);
    timer.pause();
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(5000);
    expect(onExpire).not.toHaveBeenCalled();
    timer.resume();
    vi.advanceTimersByTime(500);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});
