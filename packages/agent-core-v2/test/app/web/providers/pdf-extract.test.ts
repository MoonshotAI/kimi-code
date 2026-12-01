import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'bun:test';

import { extractPdfText } from '#/app/web/providers/pdf-extract';

function buildPdf(streamContent: Buffer, compress: boolean): Uint8Array {
  const payload = compress ? deflateSync(streamContent) : streamContent;
  const dict = compress ? '<< /Filter /FlateDecode >>' : '<< >>';
  const header = Buffer.from(`%PDF-1.4\n1 0 obj\n${dict}\nstream\n`, 'latin1');
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
  return Buffer.concat([header, payload, footer]);
}

describe('extractPdfText untrusted input limits', () => {
  it('does not inflate a FlateDecode stream beyond the decompression cap', () => {
    const bomb = Buffer.concat([
      Buffer.from('BT (bomb-marker) Tj ET', 'latin1'),
      Buffer.alloc(64 * 1024 * 1024, 0x20),
    ]);
    const pdf = buildPdf(bomb, true);

    const text = extractPdfText(pdf);

    expect(text).not.toContain('bomb-marker');
  }, 30_000);

  it('scans an unterminated hex-string run without quadratic rescanning', () => {
    const block = `BT ${'<a'.repeat(1_500_000)} ET`;
    const pdf = buildPdf(Buffer.from(block, 'latin1'), false);

    const startedAt = Date.now();
    extractPdfText(pdf);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(10_000);
  }, 15_000);

  it('still extracts hex strings that do have a closing angle bracket', () => {
    const pdf = buildPdf(Buffer.from('BT <48656c6c6f> Tj ET', 'latin1'), false);

    expect(extractPdfText(pdf)).toBe('Hello');
  });
});
