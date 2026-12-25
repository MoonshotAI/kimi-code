import { describe, expect, it } from 'vitest';

import { resourceLinkTag, resourceTag } from '#/agent/prompt/mentionTag';
import { promptMetadataTextFromContentParts } from '#/agent/prompt/promptMetadataText';
import { buildImageCompressionCaption } from '#/agent/media/image-compress';

const CAPTION = buildImageCompressionCaption({
  original: { width: 3264, height: 666, byteLength: 344 * 1024, mimeType: 'image/png' },
  final: { width: 2000, height: 408, byteLength: 282 * 1024, mimeType: 'image/png' },
  originalPath: '/tmp/originals/shot.png',
});

describe('promptMetadataTextFromContentParts', () => {
  it('uses explicit display text without exposing serialized evidence and keeps redaction', () => {
    expect(promptMetadataTextFromContentParts([{ type: 'text', text: '<browser_capture>internal evidence</browser_capture>' }], [{ display_text: 'Save button · Rename it\npassword=example-secret' }])).toBe('Save button · Rename it password=[redacted]');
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
