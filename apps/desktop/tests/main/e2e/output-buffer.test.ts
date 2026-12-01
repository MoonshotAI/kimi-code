import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createOutputBuffer } from '../../../e2e/fixtures/output-buffer';

const fixtureSource = fs.readFileSync(fileURLToPath(new URL('../../../e2e/fixtures/app.ts', import.meta.url)), 'utf8');

describe('e2e launch output capture', () => {
  it('appends incrementally and exposes the window a match may span', () => {
    const buffer = createOutputBuffer(1_000);
    expect(buffer.append('Browser MCP listening on ')).toBe('Browser MCP listening on ');
    const window = buffer.append('http://127.0.0.1:5123\n');
    expect(/Browser MCP listening on (\S+)/.exec(window)?.[1]).toBe('http://127.0.0.1:5123');
    expect(buffer.text()).toBe('Browser MCP listening on http://127.0.0.1:5123\n');
    expect(buffer.truncated).toBe(false);
  });

  it('caps retained output instead of growing without bound', () => {
    const buffer = createOutputBuffer(10);
    buffer.append('0123456789abcdef');
    expect(buffer.text()).toBe('0123456789');
    expect(buffer.truncated).toBe(true);
    buffer.append('more');
    expect(buffer.text()).toBe('0123456789');
    expect(buffer.truncated).toBe(true);
  });

  it('keeps scanning later chunks after the cap is reached', () => {
    const buffer = createOutputBuffer(4);
    buffer.append('xxxx');
    expect(/embedded server listening on (http:\/\/[^\s/]+)/.exec(buffer.append('embedded server listening on http://127.0.0.1:9\n'))?.[1])
      .toBe('http://127.0.0.1:9');
  });

  it('no longer re-joins the whole launch log for every chunk', () => {
    expect(fixtureSource).not.toContain("launchOutput.join('')");
    expect(fixtureSource).toContain('createOutputBuffer');
    expect(fixtureSource).not.toContain('output.push(text)');
  });
});
