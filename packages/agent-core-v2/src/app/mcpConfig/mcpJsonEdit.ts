import type { McpJsonFormat } from './mcpJsonFile';

interface JsonMember {
  readonly key: string;
  readonly start: number;
  readonly valueStart: number;
  readonly valueEnd: number;
}

interface JsonObjectSpan {
  readonly start: number;
  readonly end: number;
  readonly members: readonly JsonMember[];
}

export function editMcpServers(
  text: string,
  previous: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  format: McpJsonFormat,
): string | undefined {
  const root = scanObjectAt(text, skipWhitespace(text, 0));
  if (root === undefined || skipWhitespace(text, root.end) !== text.length) return undefined;
  const serversMember = root.members.find((member) => member.key === 'mcpServers');
  if (serversMember === undefined) return undefined;
  const servers = scanObjectAt(text, serversMember.valueStart);
  if (servers === undefined) return undefined;
  if (new Set(servers.members.map((member) => member.key)).size !== servers.members.length) return undefined;

  const members = servers.members;
  const removed = new Set(members.filter((member) => !Object.hasOwn(next, member.key)));
  const kept = members.filter((member) => !removed.has(member));
  const added = Object.keys(next).filter((name) => !Object.hasOwn(previous, name));
  const objectIndent = lineIndent(text, serversMember.start);

  if (kept.length === 0) {
    const replacement =
      added.length === 0 ? '{}' : reindent(JSON.stringify(pick(next, added), null, format.indent), objectIndent, format.eol);
    return splice(text, [{ start: servers.start, end: servers.end, text: replacement }]);
  }

  const edits: TextEdit[] = [];
  for (const member of kept) {
    if (sameJson(previous[member.key], next[member.key])) continue;
    edits.push({
      start: member.valueStart,
      end: member.valueEnd,
      text: reindent(JSON.stringify(next[member.key], null, format.indent), lineIndent(text, member.start), format.eol),
    });
  }
  const lastKept = kept.at(-1)!;
  const lastKeptIndex = members.indexOf(lastKept);
  members.forEach((member, index) => {
    if (!removed.has(member) || index > lastKeptIndex) return;
    edits.push({ start: member.start, end: members[index + 1]!.start, text: '' });
  });
  if (lastKeptIndex < members.length - 1) {
    edits.push({ start: lastKept.valueEnd, end: members.at(-1)!.valueEnd, text: '' });
  }
  if (added.length > 0) {
    const indent = lineIndent(text, lastKept.start);
    const inserted = added.map(
      (name) =>
        `,${format.eol}${indent}${JSON.stringify(name)}: ${reindent(JSON.stringify(next[name], null, format.indent), indent, format.eol)}`,
    );
    edits.push({ start: lastKept.valueEnd, end: lastKept.valueEnd, text: inserted.join('') });
  }
  return splice(text, edits);
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function splice(text: string, edits: readonly TextEdit[]): string {
  let out = text;
  for (const edit of [...edits].toSorted((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function pick(source: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, source[key]]));
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function reindent(json: string, indent: string, eol: string): string {
  return json.split('\n').join(`${eol}${indent}`);
}

function lineIndent(text: string, position: number): string {
  const lineStart = text.lastIndexOf('\n', position - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, position))?.[0] ?? '';
}

function scanObjectAt(text: string, start: number): JsonObjectSpan | undefined {
  if (text[start] !== '{') return undefined;
  const members: JsonMember[] = [];
  let position = skipWhitespace(text, start + 1);
  if (text[position] === '}') return { start, end: position + 1, members };
  for (;;) {
    if (text[position] !== '"') return undefined;
    const keyEnd = skipString(text, position);
    if (keyEnd === undefined) return undefined;
    const key = JSON.parse(text.slice(position, keyEnd)) as string;
    let cursor = skipWhitespace(text, keyEnd);
    if (text[cursor] !== ':') return undefined;
    const valueStart = skipWhitespace(text, cursor + 1);
    const valueEnd = skipValue(text, valueStart);
    if (valueEnd === undefined) return undefined;
    members.push({ key, start: position, valueStart, valueEnd });
    cursor = skipWhitespace(text, valueEnd);
    if (text[cursor] === '}') return { start, end: cursor + 1, members };
    if (text[cursor] !== ',') return undefined;
    position = skipWhitespace(text, cursor + 1);
  }
}

function skipValue(text: string, start: number): number | undefined {
  const first = text[start];
  if (first === '"') return skipString(text, start);
  if (first === '{' || first === '[') {
    let depth = 0;
    let position = start;
    while (position < text.length) {
      const char = text[position];
      if (char === '"') {
        const end = skipString(text, position);
        if (end === undefined) return undefined;
        position = end;
        continue;
      }
      if (char === '{' || char === '[') depth += 1;
      if (char === '}' || char === ']') {
        depth -= 1;
        if (depth === 0) return position + 1;
      }
      position += 1;
    }
    return undefined;
  }
  const match = /^[^\s,}\]]+/.exec(text.slice(start));
  return match === null ? undefined : start + match[0].length;
}

function skipString(text: string, start: number): number | undefined {
  let position = start + 1;
  while (position < text.length) {
    const char = text[position];
    if (char === '\\') {
      position += 2;
      continue;
    }
    if (char === '"') return position + 1;
    position += 1;
  }
  return undefined;
}

function skipWhitespace(text: string, start: number): number {
  let position = start;
  while (position < text.length && /\s/.test(text[position]!)) position += 1;
  return position;
}
