import { describe, expect, it } from 'vitest';

import { editMcpServers } from '#/features/mcp/app/mcpConfig/mcpJsonEdit';
import type { McpJsonFormat } from '#/features/mcp/app/mcpConfig/mcpJsonFile';

const LF: McpJsonFormat = { eol: '\n', indent: '  ', finalNewline: true };

const BASE = [
  '{',
  '  "mcpServers": {',
  '    "a": { "command": "a", "args": ["-y", "a"] },',
  '    "b": {',
  '      "type": "sse",',
  '      "url": "https://example.com/b"',
  '    },',
  '    "c": {"command": "c"}',
  '  },',
  '  "extra": [1, 2]',
  '}',
  '',
].join('\n');

function edit(text: string, next: Record<string, unknown>, format = LF): string | undefined {
  const previous = (JSON.parse(text) as { mcpServers: Record<string, unknown> }).mcpServers;
  return editMcpServers(text, previous, next, format);
}

const a = { command: 'a', args: ['-y', 'a'] };
const b = { type: 'sse', url: 'https://example.com/b' };
const c = { command: 'c' };

describe('editMcpServers', () => {
  it('replaces only the changed entry and keeps the formatting of the others', () => {
    expect(edit(BASE, { a, b: { ...b, enabled: false }, c })).toBe(
      BASE.replace(
        '"b": {\n      "type": "sse",\n      "url": "https://example.com/b"\n    }',
        '"b": {\n      "type": "sse",\n      "url": "https://example.com/b",\n      "enabled": false\n    }',
      ),
    );
  });

  it.each([
    ['the first entry', { b, c }, BASE.replace('    "a": { "command": "a", "args": ["-y", "a"] },\n', '')],
    ['a middle entry', { a, c }, BASE.replace('    "b": {\n      "type": "sse",\n      "url": "https://example.com/b"\n    },\n', '')],
    ['the last entry', { a, b }, BASE.replace(',\n    "c": {"command": "c"}', '')],
    ['the last two entries', { a }, BASE.replace(',\n    "b": {\n      "type": "sse",\n      "url": "https://example.com/b"\n    },\n    "c": {"command": "c"}', '')],
    ['every entry', {}, BASE.replace(/"mcpServers": \{[\s\S]*?\n {2}\}/, '"mcpServers": {}')],
  ])('removes %s', (_label, next, expected) => {
    expect(edit(BASE, next)).toBe(expected);
  });

  it('appends new entries after the last one at the same indentation', () => {
    expect(edit(BASE, { a, b, c, d: { command: 'd', args: ['x'] } })).toBe(
      BASE.replace(
        '    "c": {"command": "c"}\n',
        '    "c": {"command": "c"},\n    "d": {\n      "command": "d",\n      "args": [\n        "x"\n      ]\n    }\n',
      ),
    );
  });

  it('removes the last entry and appends a new one in the same edit', () => {
    expect(edit(BASE, { a, b, d: { command: 'd' } })).toBe(
      BASE.replace('    "c": {"command": "c"}\n', '    "d": {\n      "command": "d"\n    }\n'),
    );
  });

  it('fills an empty server object', () => {
    expect(edit('{\n  "mcpServers": {}\n}\n', { d: { command: 'd' } })).toBe(
      '{\n  "mcpServers": {\n    "d": {\n      "command": "d"\n    }\n  }\n}\n',
    );
  });

  it('keeps CRLF line endings and tab indentation in inserted text', () => {
    const text = '{\r\n\t"mcpServers": {\r\n\t\t"a": {"command": "a"}\r\n\t}\r\n}\r\n';
    expect(edit(text, { a: { command: 'a' }, d: { command: 'd' } }, { eol: '\r\n', indent: '\t', finalNewline: true })).toBe(
      '{\r\n\t"mcpServers": {\r\n\t\t"a": {"command": "a"},\r\n\t\t"d": {\r\n\t\t\t"command": "d"\r\n\t\t}\r\n\t}\r\n}\r\n',
    );
  });

  it('keeps strings with braces, quotes and escapes intact', () => {
    const text = '{"mcpServers": {"a": {"command": "echo", "args": ["}{\\"]"]}, "b": {"command": "b"}}}';
    expect(edit(text, { a: { command: 'echo', args: ['}{"]'] }, b: { command: 'b', enabled: false } })).toBe(
      '{"mcpServers": {"a": {"command": "echo", "args": ["}{\\"]"]}, "b": {\n  "command": "b",\n  "enabled": false\n}}}',
    );
  });

  it('declines files it cannot edit in place', () => {
    expect(editMcpServers('{"theme": "dark"}', {}, { a: c }, LF)).toBeUndefined();
    expect(editMcpServers('{"mcpServers": {"a": {}, "a": {}}}', { a: {} }, {}, LF)).toBeUndefined();
  });
});
