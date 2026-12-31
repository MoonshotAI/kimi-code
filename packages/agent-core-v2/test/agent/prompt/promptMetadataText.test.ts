import { describe, expect, it } from 'vitest';

import { resourceLinkTag, resourceTag } from '#/agent/prompt/mentionTag';
import { promptMetadataTextFromContentParts } from '#/agent/prompt/promptMetadataText';
import { buildImageCompressionCaption } from '#/features/media/image-compress';

const CAPTION = buildImageCompressionCaption({
  original: { width: 3264, height: 666, byteLength: 344 * 1024, mimeType: 'image/png' },
  final: { width: 2000, height: 408, byteLength: 282 * 1024, mimeType: 'image/png' },
  originalPath: '/tmp/originals/shot.png',
});

describe('promptMetadataTextFromContentParts', () => {
  it('uses explicit display text without exposing serialized evidence and keeps redaction', () => {
    expect(promptMetadataTextFromContentParts([{ type: 'text', text: '<browser_capture>internal evidence</browser_capture>' }], [{ display_text: 'Save button · Rename it\npassword=example-secret' }])).toBe('Save button · Rename it password=[redacted]');
  });

  it.each([
    'packages/agent-core-v2/src/features/files/tools/read/readTool.ts',
    'src/components/settings/AccountPreferencesPanel.tsx',
    'packages/agent-core-v2/src/features/interaction/tools',
    '/Users/alice/Developer/my-project/packages/web-client/src',
    'src/features/reconnect-banner/useACPSessionBanner.test.tsx',
    'reports/2026/20261226/kimi-code-131/nightly-summary/overview.md',
  ])('keeps the long path %s', (path) => {
    expect(promptMetadataTextFromContentParts([{ type: 'text', text: `Look at ${path} please` }])).toBe(`Look at ${path} please`);
  });

  it.each([
    'https://open.feishu.cn/open-apis/bot/v2/hook/3f9a1c62-7be4-4d05-9a1e-5c2b8f7d6e01',
    'open.feishu.cn/open-apis/bot/v2/hook/3f9a1c62-7be4-4d05-9a1e-5c2b8f7d6e01',
    'https://hooks.zapier.com/hooks/catch/12345678/abcdefghijklmnopqr/',
    'deadbeef12345678/deadbeef12345678/deadbeef12345678',
    'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY.trim()',
  ])('hides the secret part of %s', (text) => {
    const shown = promptMetadataTextFromContentParts([{ type: 'text', text: `Use ${text} now` }]);
    expect(shown).toContain('[redacted]');
    expect(shown).not.toMatch(/5c2b8f7d6e01|abcdefghijklmnopqr|deadbeef|wJalr|EXAMPLEKEY/);
  });

  it.each([
    'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    'aB3dE5fG7hI9/jK1lM3nO5pQ7+rS9tU1vW3xY5zA7bC9dE1f',
    'https://hooks.example.com/services/T00000000/B00000000/aZ3kQ9xW2mN7pL5vR8tY1cH4',
    'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    'build/deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    'uploads/wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY/photo.png',
  ])('still hides the long token in %s', (text) => {
    const shown = promptMetadataTextFromContentParts([{ type: 'text', text: `Use ${text} now` }]);
    expect(shown).toContain('[redacted]');
    expect(shown).not.toContain(text.split('/').at(-1) === 'photo.png' ? 'wJalr' : text.split('/').at(-1));
  });

  it('joins complete display records in order and does not drop an input with missing metadata', () => {
    const parts = [{ type: 'text' as const, text: 'complete fallback' }];
    expect(promptMetadataTextFromContentParts(parts, [{ display_text: 'one' }, { display_text: 'two' }])).toBe('one two');
    expect(promptMetadataTextFromContentParts(parts, [{ display_text: 'one' }, {}])).toBe('complete fallback');
    expect(promptMetadataTextFromContentParts(parts, [{ display_text: 3 }])).toBe('complete fallback');
    expect(promptMetadataTextFromContentParts(parts, [{ display_text: 'x'.repeat(5_000) }])?.length).toBeLessThanOrEqual(4_000);
  });

  it('renders text and media placeholders', () => {
    const text = promptMetadataTextFromContentParts([
      { type: 'text', text: 'look at this' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
    ]);
    expect(text).toBe('look at this [image]');
  });

  it('keeps a standalone image-compression caption out of the metadata text', () => {
    const text = promptMetadataTextFromContentParts([
      { type: 'text', text: CAPTION },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
    ]);
    expect(text).toBe('[image]');
  });

  it('strips a caption merged into the user text and keeps the rest', () => {
    const text = promptMetadataTextFromContentParts([
      { type: 'text', text: `能展示但是没有快捷键提示${CAPTION}` },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
    ]);
    expect(text).toBe('能展示但是没有快捷键提示 [image]');
    expect(text).not.toContain('<system>');
    expect(text).not.toContain('Image compressed');
  });

  it('keeps an upload <image path> tag out of the metadata text', () => {
    const text = promptMetadataTextFromContentParts([
      { type: 'text', text: 'what is this?' },
      { type: 'text', text: '<image path="/Users/alice/cache/f_123.png"></image>' },
      { type: 'image_url', imageUrl: { url: 'kimi-file://f_123?path=%2FUsers%2Falice%2Fcache%2Ff_123.png' } },
    ]);
    expect(text).toBe('what is this? [image]');
    expect(text).not.toContain('/Users/alice');
  });

  it('keeps a bare <image path> tag out of the metadata text', () => {
    const text = promptMetadataTextFromContentParts([
      { type: 'text', text: '<image path="/cache/f_123.png">' },
      { type: 'text', text: 'describe it' },
    ]);
    expect(text).toBe('describe it');
    expect(text).not.toContain('/cache');
  });

  it('names a mentioned file or link instead of quoting its tag and contents', () => {
    const titled = (text: string): string | undefined => promptMetadataTextFromContentParts([{ type: 'text', text: 'Explain ' }, { type: 'text', text }]);
    expect(titled(resourceTag('file:///work/src/%E4%B8%BB.ts#L1:3', 'const secret = 1;\n'))).toBe('Explain @主.ts');
    expect(titled(resourceTag('file:///work/src/', 'main.ts'))).toBe('Explain @src');
    expect(titled(resourceTag('file:///work/100%.ts', ''))).toBe('Explain @100%.ts');
    expect(titled(resourceTag('note:', 'x'))).toBe('Explain @note:');
    expect(titled(resourceLinkTag('https://example.com/7', 'Issue "7"'))).toBe('Explain @Issue "7"');
    expect(titled('<resource uri="a">how do I close this tag?')).toBe('Explain <resource uri="a">how do I close this tag?');
  });
});
