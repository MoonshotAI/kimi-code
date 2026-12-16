import { findNodeAtLocation, parseTree, type Node, type ParseError } from 'jsonc-parser';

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
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  if (root?.type !== 'object' || errors.length > 0) return undefined;
  const serversNode = findNodeAtLocation(root, ['mcpServers']);
  if (serversNode?.type !== 'object' || serversNode.parent === undefined) return undefined;
  const servers = objectSpan(serversNode);
  if (new Set(servers.members.map((member) => member.key)).size !== servers.members.length) return undefined;

  const members = servers.members;
  const removed = new Set(members.filter((member) => !Object.hasOwn(next, member.key)));
  const kept = members.filter((member) => !removed.has(member));
  const added = Object.keys(next).filter((name) => !Object.hasOwn(previous, name));
  const objectIndent = lineIndent(text, serversNode.parent.offset);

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

function objectSpan(node: Node): JsonObjectSpan {
  return {
    start: node.offset,
    end: node.offset + node.length,
    members: (node.children ?? []).map((member) => {
      const [key, value] = member.children ?? [];
      return {
        key: String(key?.value),
        start: member.offset,
        valueStart: value?.offset ?? member.offset,
        valueEnd: (value?.offset ?? member.offset) + (value?.length ?? 0),
      };
    }),
  };
}
