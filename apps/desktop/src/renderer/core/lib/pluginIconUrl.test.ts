import { describe, expect, it } from 'vitest';
import {
  isSafePluginDataImageUri,
  isSafePluginImageUrl,
  isSafePluginSvgDataImageUri,
  PLUGIN_ICON_DATA_URI_MAX_LENGTH,
  PLUGIN_ICON_MAX_RAW_BYTES,
} from './pluginIconUrl';

describe('pluginIconUrl', () => {
  it('accepts base64 data:image URIs encoded from raw images up to 256 KB and rejects larger payloads', () => {
    const exactLimitUri = `data:image/png;base64,${Buffer.alloc(PLUGIN_ICON_MAX_RAW_BYTES, 1).toString('base64')}`;
    expect(exactLimitUri.length).toBeLessThanOrEqual(PLUGIN_ICON_DATA_URI_MAX_LENGTH);
    expect(isSafePluginDataImageUri(exactLimitUri)).toBe(true);
    expect(isSafePluginImageUrl(exactLimitUri)).toBe(true);

    const oversizedUri = `data:image/png;base64,${Buffer.alloc(PLUGIN_ICON_MAX_RAW_BYTES + 128, 1).toString('base64')}`;
    expect(oversizedUri.length).toBeGreaterThan(PLUGIN_ICON_DATA_URI_MAX_LENGTH);
    expect(isSafePluginDataImageUri(oversizedUri)).toBe(false);
    expect(isSafePluginImageUrl(oversizedUri)).toBe(false);
  });

  it.each([
    { url: 'https://catalog.example.com/icons/board.png', expected: true },
    { url: 'http://intranet.example.com/icons/board.svg', expected: true },
    { url: '/api/v1/plugin-assets/tok/board/icon.svg', expected: true },
    { url: '/devices/device-1/api/v1/plugin-assets/tok/board/icon.svg', expected: true },
    { url: '//remote-relay.example.com/api/v1/plugin-assets/tok/board/icon.svg', expected: false },
    { url: 'blob:http://localhost:5173/1234', expected: true },
    { url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>', expected: true },
    { url: 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E', expected: true },
    { url: 'https://user:secret@catalog.example.com/icons/board.png', expected: false },
    { url: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', expected: false },
    { url: 'javascript:alert(1)', expected: false },
    { url: 'file:///etc/passwd', expected: false },
  ])('validates $url -> $expected', ({ url, expected }) => {
    expect(isSafePluginImageUrl(url)).toBe(expected);
  });

  it('restricts isSafePluginSvgDataImageUri to safe data:image/svg+xml payloads', () => {
    expect(isSafePluginSvgDataImageUri('data:image/svg+xml;base64,PHN2Zy8+')).toBe(true);
    expect(isSafePluginSvgDataImageUri('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe(true);
    expect(isSafePluginSvgDataImageUri('data:image/svg+xml,%3Csvg%2F%3E')).toBe(true);
    expect(isSafePluginSvgDataImageUri('data:image/png;base64,iVBORw0KGgo=')).toBe(false);
    expect(isSafePluginSvgDataImageUri('data:image/svg+xml;utf8,<svg>\u0000</svg>')).toBe(false);
  });
});
