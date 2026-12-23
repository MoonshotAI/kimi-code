import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDuration } from '../../../src/renderer/core/lib/formatDuration';

describe('formatDuration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('formats English with narrow style and Chinese with spaced short units', () => {
    expect(formatDuration(45_000, 'en')).toBe('45s');
    expect(formatDuration(297_000, 'en')).toBe('4m 57s');
    expect(formatDuration(3_900_000, 'en')).toBe('1h 5m');
    expect(formatDuration(45_000, 'zh')).toBe('45 秒');
    expect(formatDuration(297_000, 'zh-CN')).toBe('4 分钟 57 秒');
    expect(formatDuration(3_900_000, 'zh')).toBe('1 小时 5 分钟');
  });

  it('floors sub-second spans, keeps sub-day unit rules, and carries 24h into days', () => {
    expect(formatDuration(999, 'en')).toBe('');
    expect(formatDuration(60_000, 'en')).toBe('1m');
    expect(formatDuration(3_600_000, 'en')).toBe('1h');
    expect(formatDuration(86_399_999, 'en')).toBe('23h 59m');
    expect(formatDuration(86_400_000, 'en')).toBe('1d');
    expect(formatDuration(2_877_480_000, 'en')).toBe('33d 7h');
    expect(formatDuration(2_877_480_000, 'zh')).toBe('33 天 7 小时');
  });

  it('keeps at most two non-zero units at day scale', () => {
    expect(formatDuration((3 * 86_400 + 5 * 60) * 1000, 'en')).toBe('3d 5m');
    expect(formatDuration((3 * 86_400 + 5 * 60) * 1000, 'zh')).toBe('3 天 5 分钟');
    expect(formatDuration((86_400 + 45) * 1000, 'en')).toBe('1d 45s');
  });

  it('clamps negative and non-finite inputs and supports explicit zero seconds', () => {
    expect(formatDuration(-5_000, 'en')).toBe('');
    expect(formatDuration(Number.NaN, 'zh')).toBe('');
    expect(formatDuration(0, 'en', { secondsDisplay: 'always' })).toBe('0s');
    expect(formatDuration(180_000, 'en', { secondsDisplay: 'always' })).toBe('3m');
    expect(formatDuration(420, 'zh', { secondsDisplay: 'always' })).toBe('0 秒');
  });

  it('supports minute precision with zero-valued units kept', () => {
    const opts = { precision: 'minute', keepZeroUnits: true } as const;
    expect(formatDuration((3 * 86_400 + 4 * 60 + 59) * 1000, 'en', opts)).toBe('3d 0h 4m');
    expect(formatDuration((3 * 86_400 + 4 * 60 + 59) * 1000, 'zh', opts)).toBe('3 天 0 小时 4 分钟');
    expect(formatDuration((86_400 + 2 * 3600 + 10 * 60) * 1000, 'en', opts)).toBe('1d 2h 10m');
    expect(formatDuration(4 * 3_600_000, 'en', opts)).toBe('4h 0m');
    expect(formatDuration(4 * 3_600_000, 'zh', opts)).toBe('4 小时 0 分钟');
    expect(formatDuration(45 * 60_000, 'zh', opts)).toBe('45 分钟');
    expect(formatDuration((30 * 60 + 45) * 1000, 'en', opts)).toBe('30m');
    expect(formatDuration((30 * 60 + 45) * 1000, 'zh', opts)).toBe('30 分钟');
    expect(formatDuration(30_000, 'en', opts)).toBe('30s');
  });

  it('falls back to locale-aware units with day carry when Intl.DurationFormat is unavailable', () => {
    vi.stubGlobal('Intl', { ...Intl, DurationFormat: undefined });
    expect(formatDuration(297_000, 'en')).toBe('4m57s');
    expect(formatDuration(2_877_480_000, 'en')).toBe('33d7h');
    expect(formatDuration(297_000, 'zh')).toBe('4 分钟 57 秒');
    expect(formatDuration(2_877_480_000, 'zh')).toBe('33 天 7 小时');
    expect(formatDuration(0, 'zh', { secondsDisplay: 'always' })).toBe('0 秒');
    expect(formatDuration((3 * 86_400 + 4 * 60) * 1000, 'en', { precision: 'minute', keepZeroUnits: true })).toBe('3d0h4m');
    expect(formatDuration((3 * 86_400 + 4 * 60) * 1000, 'zh', { precision: 'minute', keepZeroUnits: true })).toBe('3 天 0 小时 4 分钟');
    expect(formatDuration((30 * 60 + 45) * 1000, 'en', { precision: 'minute', keepZeroUnits: true })).toBe('30m');
    expect(formatDuration((30 * 60 + 45) * 1000, 'zh', { precision: 'minute', keepZeroUnits: true })).toBe('30 分钟');
  });
});
