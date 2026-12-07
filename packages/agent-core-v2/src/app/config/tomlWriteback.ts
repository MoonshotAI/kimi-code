import { stringify as stringifyToml } from 'smol-toml';
import { type AST, getStaticTOMLValue, parseTOML, traverseNodes } from 'toml-eslint-parser';

import { isPlainObject as isPlainRecord } from './configPure';

function isTableRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value) && !(value instanceof Date);
}

export interface DomainUpdate {
  readonly snakeKey: string;
  readonly previousValue: unknown;
  readonly nextValue: unknown;
  readonly inlineEntryTables?: readonly string[];
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

type Path = readonly (string | number)[];

function detectEol(text: string): string {
  const index = text.indexOf('\n');
  return index > 0 && text.charAt(index - 1) === '\r' ? '\r\n' : '\n';
}

function lineStart(text: string, offset: number): number {
  const index = text.lastIndexOf('\n', Math.max(0, offset - 1));
  return index === -1 ? 0 : index + 1;
}

function lineEnd(text: string, offset: number): number {
  const index = text.indexOf('\n', offset);
  return index === -1 ? text.length : index + 1;
}

function keySegments(key: AST.TOMLKey): string[] {
  return key.keys.map((segment) => (segment.type === 'TOMLBare' ? segment.name : segment.value));
}

function formatKeySegment(segment: string): string {
  return /^[A-Za-z0-9_-]+$/.test(segment) ? segment : JSON.stringify(segment);
}

function pathStartsWith(path: Path, prefix: Path): boolean {
  if (path.length < prefix.length) return false;
  return prefix.every((segment, index) => path[index] === segment);
}

function pathsEqual(a: Path, b: Path): boolean {
  return a.length === b.length && pathStartsWith(a, b);
}

function dateKindOf(value: Date): string {
  const date = value as Date & {
    isDate?: () => boolean;
    isTime?: () => boolean;
    isLocal?: () => boolean;
  };
  if (date.isDate?.() === true) return 'local-date';
  if (date.isTime?.() === true) return 'local-time';
  if (date.isLocal?.() === true) return 'local-date-time';
  return 'offset-date-time';
}

function tomlEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (a instanceof Date && b instanceof Date) {
    return dateKindOf(a) === dateKindOf(b) && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry, index) => tomlEqual(entry, b[index]));
  }
  if (isTableRecord(a) && isTableRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && tomlEqual(a[key], b[key]))
    );
  }
  return false;
}

function serializeValueText(value: unknown, eol: string): string | undefined {
  const serialized = stringifyToml({ value });
  if (!serialized.startsWith('value = ')) return undefined;
  const text = serialized.slice('value = '.length).replace(/\n$/, '');
  return eol === '\n' ? text : text.replaceAll('\n', eol);
}

function serializeTableBlock(path: Path, value: unknown, eol: string): string {
  let nested: unknown = value;
  for (let i = path.length - 1; i >= 0; i--) {
    nested = { [String(path[i])]: nested };
  }
  const text = stringifyToml(nested as Record<string, unknown>);
  return eol === '\n' ? text : text.replaceAll('\n', eol);
}

function serializeInlineValueText(value: unknown, eol: string): string | undefined {
  if (isTableRecord(value)) return serializeInlineTableText(value, eol);
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const entry of value) {
      const rendered = serializeInlineValueText(entry, eol);
      if (rendered === undefined) return undefined;
      items.push(rendered);
    }
    return items.length === 0 ? '[]' : `[ ${items.join(', ')} ]`;
  }
  const rendered = serializeValueText(value, eol);
  return rendered !== undefined && !rendered.includes('\n') ? rendered : undefined;
}

function serializeInlineTableText(value: Record<string, unknown>, eol: string): string | undefined {
  const entries: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    const rendered = serializeInlineValueText(entry, eol);
    if (rendered === undefined) return undefined;
    entries.push(`${formatKeySegment(key)} = ${rendered}`);
  }
  return entries.length === 0 ? '{}' : `{ ${entries.join(', ')} }`;
}

function serializeEntryTableBlock(
  path: Path,
  entries: Record<string, unknown>,
  eol: string,
): string | undefined {
  const lines = [`[${path.map((segment) => formatKeySegment(String(segment))).join('.')}]`];
  for (const [key, entry] of Object.entries(entries)) {
    const rendered = serializeInlineValueText(entry, eol);
    if (rendered === undefined) return undefined;
    lines.push(`${formatKeySegment(key)} = ${rendered}`);
  }
  return `${lines.join(eol)}${eol}`;
}

function valueAt(value: unknown, path: Path): unknown {
  let current = value;
  for (const segment of path) {
    if (!isTableRecord(current)) return undefined;
    current = current[String(segment)];
  }
  return current;
}

function withoutPath(value: Record<string, unknown>, path: Path): Record<string, unknown> {
  const [head, ...rest] = path;
  const copy = { ...value };
  const key = String(head);
  if (rest.length === 0) {
    delete copy[key];
  } else if (isTableRecord(copy[key])) {
    copy[key] = withoutPath(copy[key], rest);
  }
  return copy;
}

function isArrayOfTablesValue(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every((entry) => isTableRecord(entry));
}

function enclosingKeyPath(node: AST.TOMLNode): Path {
  if (node.type === 'TOMLKeyValue') {
    return [...enclosingKeyPath(node.parent), ...keySegments(node.key)];
  }
  if (node.type === 'TOMLTable') return node.resolvedKey;
  if (node.type === 'TOMLInlineTable') return enclosingKeyPath(node.parent);
  if (node.type === 'TOMLArray' && node.parent.type === 'TOMLArray') {
    return [...enclosingKeyPath(node.parent), node.parent.elements.indexOf(node)];
  }
  if (node.type === 'TOMLArray') return enclosingKeyPath(node.parent);
  return [];
}

function collectDateKinds(ast: AST.TOMLProgram): Map<string, string> {
  const kinds = new Map<string, string>();
  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== 'TOMLValue') return;
      if (!node.kind.endsWith('date') && !node.kind.endsWith('time')) return;
      kinds.set(JSON.stringify(enclosingKeyPath(node.parent)), node.kind);
    },
    leaveNode() {},
  });
  return kinds;
}

function verifyPlannedText(plannedText: string, expected: Record<string, unknown>): boolean {
  if (plannedText.trim().length === 0) return Object.keys(expected).length === 0;
  try {
    const actualAst = parseTOML(plannedText, { tomlVersion: '1.0' });
    const expectedAst = parseTOML(stringifyToml(expected), { tomlVersion: '1.0' });
    if (!tomlEqual(getStaticTOMLValue(actualAst), getStaticTOMLValue(expectedAst))) return false;
    const actualKinds = collectDateKinds(actualAst);
    const expectedKinds = collectDateKinds(expectedAst);
    return (
      actualKinds.size === expectedKinds.size &&
      [...actualKinds].every(([path, kind]) => expectedKinds.get(path) === kind)
    );
  } catch {
    return false;
  }
}

function normalizeEdits(text: string, edits: readonly TextEdit[]): TextEdit[] | undefined {
  const indexed = edits.map((edit, index) => ({ edit, index }));
  indexed.sort((a, b) => a.edit.start - b.edit.start || a.edit.end - b.edit.end || a.index - b.index);
  const merged: TextEdit[] = [];
  for (const { edit } of indexed) {
    const prev = merged.at(-1);
    if (prev === undefined) {
      merged.push(edit);
      continue;
    }
    if (prev.start === edit.start && prev.end === edit.end) {
      if (prev.start !== prev.end) {
        if (prev.text !== edit.text) return undefined;
        continue;
      }
      merged[merged.length - 1] = { ...prev, text: prev.text + edit.text };
      continue;
    }
    if (edit.start < prev.end) return undefined;
    if (prev.text === '' && edit.text === '' && /^[ \t\r\n]*$/.test(text.slice(prev.end, edit.start))) {
      merged[merged.length - 1] = { start: prev.start, end: edit.end, text: '' };
      continue;
    }
    merged.push(edit);
  }
  return merged.toReversed();
}

class TomlWritebackPlanner {
  private readonly edits: TextEdit[] = [];
  private readonly eol: string;
  private readonly rootKvs: AST.TOMLKeyValue[];
  private readonly tables: AST.TOMLTable[];
  private readonly inlineEntryPaths: Path[] = [];

  constructor(
    private readonly text: string,
    private readonly ast: AST.TOMLProgram,
  ) {
    this.eol = detectEol(text);
    this.rootKvs = ast.body[0].body.filter(
      (node): node is AST.TOMLKeyValue => node.type === 'TOMLKeyValue',
    );
    this.tables = ast.body[0].body.filter((node): node is AST.TOMLTable => node.type === 'TOMLTable');
  }

  get editCount(): number {
    return this.edits.length;
  }

  rollbackTo(checkpoint: number): void {
    this.edits.length = checkpoint;
  }

  planDomain(update: DomainUpdate): boolean {
    if (tomlEqual(update.previousValue, update.nextValue)) return true;
    for (const key of update.inlineEntryTables ?? []) {
      this.inlineEntryPaths.push([update.snakeKey, key]);
    }
    const previous =
      update.previousValue === undefined ? {} : { [update.snakeKey]: update.previousValue };
    const next = update.nextValue === undefined ? {} : { [update.snakeKey]: update.nextValue };
    const checkpoint = this.editCount;
    if (this.planObjectEntries([], previous, next)) return true;
    this.rollbackTo(checkpoint);
    if (update.previousValue !== undefined) this.removePath([update.snakeKey]);
    return this.insertPath([update.snakeKey], update.nextValue);
  }

  apply(): string | undefined {
    if (this.edits.length === 0) return this.text;
    const ordered = normalizeEdits(this.text, this.edits);
    if (ordered === undefined) return undefined;
    let out = this.text;
    for (let i = 0; i < ordered.length; i++) {
      const edit = ordered[i]!;
      const next = ordered[i + 1];
      let insertion = edit.text;
      if (edit.start === edit.end && insertion.length > 0) {
        const prefixEnd =
          next !== undefined && next.end === edit.start && next.text === '' ? next.start : edit.start;
        const before = out.slice(0, prefixEnd);
        if (before.length > 0 && !before.endsWith('\n')) insertion = this.eol + insertion;
        if (out.slice(edit.end).length > 0 && !insertion.endsWith('\n')) insertion += this.eol;
      }
      out = out.slice(0, edit.start) + insertion + out.slice(edit.end);
    }
    const tailDeletions = ordered.filter((edit) => edit.text === '' && edit.end === this.text.length);
    if (tailDeletions.length === 0) return out;
    const earliestTailStart = Math.min(...tailDeletions.map((edit) => edit.start));
    const hasTailInsertion = ordered.some(
      (edit) => edit.text.length > 0 && edit.start >= earliestTailStart,
    );
    if (hasTailInsertion) return out;
    const trimmed = out.replace(/(?:[ \t]*\r?\n)+$/, '');
    return this.text.endsWith('\n') && trimmed.length > 0 ? `${trimmed}${this.eol}` : trimmed;
  }

  private planObjectEntries(
    path: readonly string[],
    previous: Record<string, unknown>,
    next: Record<string, unknown>,
  ): boolean {
    const keys = [...new Set([...Object.keys(previous), ...Object.keys(next)])];
    for (const key of keys) {
      const prev = previous[key];
      const nextValue = next[key];
      if (tomlEqual(prev, nextValue)) continue;
      const childPath = [...path, key];
      if (nextValue === undefined) {
        this.removePath(childPath);
        continue;
      }
      if (
        prev !== undefined &&
        isTableRecord(nextValue) &&
        this.isInlineEntryTable(childPath) &&
        !this.holdsInlineEntries(childPath)
      ) {
        this.removePath(childPath);
        if (!this.insertPath(childPath, nextValue)) return false;
        continue;
      }
      if (prev === undefined) {
        if (!this.insertPath(childPath, nextValue)) return false;
        continue;
      }
      if (isTableRecord(prev) && isTableRecord(nextValue)) {
        const directKv = this.findLeafKv(childPath);
        if (directKv?.value.type === 'TOMLInlineTable') {
          const checkpoint = this.editCount;
          if (this.planInlineTableEntries(directKv.value, prev, nextValue)) continue;
          this.rollbackTo(checkpoint);
          if (!this.replaceValue(directKv, nextValue)) return false;
          continue;
        }
        if (this.tablesUnder(childPath).some((table) => table.kind === 'array')) {
          this.removePath(childPath);
          if (!this.insertPath(childPath, nextValue)) return false;
          continue;
        }
        if (!this.planObjectEntries(childPath, prev, nextValue)) return false;
        continue;
      }
      const leaf = this.findLeafKv(childPath);
      if (leaf !== undefined && !isArrayOfTablesValue(nextValue) && this.replaceValue(leaf, nextValue)) {
        continue;
      }
      this.removePath(childPath);
      if (!this.insertPath(childPath, nextValue)) return false;
    }
    return true;
  }

  private planInlineTableEntries(
    table: AST.TOMLInlineTable,
    previous: Record<string, unknown>,
    next: Record<string, unknown>,
  ): boolean {
    const existing = new Map(
      table.body
        .filter((kv) => kv.key.keys.length === 1)
        .map((kv) => [keySegments(kv.key)[0]!, kv] as const),
    );
    if (existing.size !== table.body.length || existing.size !== Object.keys(next).length) {
      return false;
    }
    for (const [key, kv] of existing) {
      if (!Object.hasOwn(next, key)) return false;
      const nextValue = next[key];
      if (tomlEqual(previous[key], nextValue)) continue;
      if (isTableRecord(nextValue) || Array.isArray(nextValue)) return false;
      if (!this.replaceValue(kv, nextValue)) return false;
    }
    return true;
  }

  private replaceValue(kv: AST.TOMLKeyValue, value: unknown): boolean {
    const valueText = isTableRecord(value)
      ? serializeInlineTableText(value, this.eol)
      : serializeValueText(value, this.eol);
    if (valueText === undefined) return false;
    this.edits.push({ start: kv.value.range[0], end: kv.value.range[1], text: valueText });
    return true;
  }

  private removePath(path: Path): void {
    for (const table of this.tablesUnder(path)) {
      this.removeNode(table);
    }
    for (let i = path.length - 1; i >= 0; i--) {
      if (typeof path[i] === 'number') continue;
      const container = i === 0 ? this.rootKvs : this.standardTableAt(path.slice(0, i))?.body;
      if (container === undefined) continue;
      const prefix = path.slice(i);
      for (const kv of container) {
        if (pathStartsWith(keySegments(kv.key), prefix)) this.removeNode(kv);
      }
    }
  }

  private removeNode(node: AST.TOMLTable | AST.TOMLKeyValue): void {
    this.edits.push({
      start: lineStart(this.text, node.range[0]),
      end: lineEnd(this.text, node.range[1]),
      text: '',
    });
  }

  private insertPath(path: Path, value: unknown): boolean {
    const entryText = this.isInlineEntryTable(path.slice(0, -1))
      ? serializeInlineValueText(value, this.eol)
      : undefined;
    if (entryText === undefined && (isTableRecord(value) || isArrayOfTablesValue(value))) {
      const block = this.serializeBlock(path, value);
      const offset = this.tableInsertionOffset(path);
      this.edits.push({ start: offset, end: offset, text: block });
      return true;
    }
    if (path.length === 1) {
      const block = serializeTableBlock(path, value, this.eol);
      const offset = this.rootScalarInsertionOffset();
      this.edits.push({ start: offset, end: offset, text: block });
      return true;
    }
    const parentPath = path.slice(0, -1);
    const key = String(path[path.length - 1]);
    const valueText = entryText ?? serializeValueText(value, this.eol);
    if (valueText === undefined) return false;
    const parentTable = this.standardTableAt(parentPath);
    if (parentTable !== undefined) {
      const offset = lineEnd(this.text, parentTable.range[1]);
      this.edits.push({
        start: offset,
        end: offset,
        text: `${formatKeySegment(key)} = ${valueText}${this.eol}`,
      });
      return true;
    }
    for (let i = parentPath.length - 1; i >= 0; i--) {
      const container = i === 0 ? this.rootKvs : this.standardTableAt(parentPath.slice(0, i))?.body;
      if (container === undefined) continue;
      const prefix = parentPath.slice(i);
      const dotted = container.filter((kv) => pathStartsWith(keySegments(kv.key), prefix));
      if (dotted.length === 0) continue;
      const dottedKey = [...prefix.map(String), key].map(formatKeySegment).join('.');
      const offset = lineEnd(this.text, dotted.at(-1)!.range[1]);
      this.edits.push({ start: offset, end: offset, text: `${dottedKey} = ${valueText}${this.eol}` });
      return true;
    }
    const block = this.serializeBlock(parentPath, { [key]: value });
    const firstNested = this.tablesUnder(parentPath)[0];
    const offset =
      firstNested === undefined ? this.text.length : this.attachedCommentStart(firstNested.range[0]);
    this.edits.push({ start: offset, end: offset, text: block });
    return true;
  }

  private isInlineEntryTable(path: Path): boolean {
    return this.inlineEntryPaths.some((entryPath) => pathsEqual(entryPath, path));
  }

  private holdsInlineEntries(path: Path): boolean {
    if (this.findLeafKv(path) !== undefined) return true;
    const table = this.standardTableAt(path);
    return (
      table !== undefined &&
      this.tablesUnder(path).length === 1 &&
      table.body.every((kv) => kv.key.keys.length === 1)
    );
  }

  private serializeBlock(path: Path, value: unknown): string {
    for (const entryPath of this.inlineEntryPaths) {
      if (!pathStartsWith(entryPath, path) || !isTableRecord(value)) continue;
      const relative = entryPath.slice(path.length);
      const entries = valueAt(value, relative);
      if (!isTableRecord(entries)) continue;
      const entryBlock = serializeEntryTableBlock(entryPath, entries, this.eol);
      if (entryBlock === undefined) continue;
      if (relative.length === 0) return entryBlock;
      const rest = withoutPath(value, relative);
      if (Object.keys(rest).length === 0) return entryBlock;
      return `${this.serializeBlock(path, rest)}${this.eol}${entryBlock}`;
    }
    return serializeTableBlock(path, value, this.eol);
  }

  private standardTableAt(path: Path): AST.TOMLTable | undefined {
    return this.tables.find(
      (table) => table.kind === 'standard' && pathsEqual(table.resolvedKey, path),
    );
  }

  private tablesUnder(path: Path): AST.TOMLTable[] {
    return this.tables.filter((table) => pathStartsWith(table.resolvedKey, path));
  }

  private findLeafKv(path: Path): AST.TOMLKeyValue | undefined {
    if (path.some((segment) => typeof segment === 'number')) return undefined;
    for (let i = path.length - 1; i >= 0; i--) {
      const container = i === 0 ? this.rootKvs : this.standardTableAt(path.slice(0, i))?.body;
      if (container === undefined) continue;
      const rest = path.slice(i);
      const match = container.find((kv) => pathsEqual(keySegments(kv.key), rest));
      if (match !== undefined) return match;
    }
    return undefined;
  }

  private tableInsertionOffset(path: Path): number {
    const nested = this.tablesUnder(path);
    if (nested.length > 0) return lineEnd(this.text, nested.at(-1)!.range[1]);
    if (path.length > 1) {
      const siblings = this.tablesUnder(path.slice(0, -1));
      if (siblings.length > 0) return lineEnd(this.text, siblings.at(-1)!.range[1]);
    }
    return this.text.length;
  }

  private rootScalarInsertionOffset(): number {
    for (const node of this.ast.body[0].body) {
      if (node.type === 'TOMLTable') return this.attachedCommentStart(node.range[0]);
    }
    const lastRootKv = this.rootKvs.at(-1);
    return lastRootKv === undefined ? this.text.length : lineEnd(this.text, lastRootKv.range[1]);
  }

  private attachedCommentStart(offset: number): number {
    let precedingEnd = 0;
    for (const node of this.ast.body[0].body) {
      if (node.range[0] >= offset) break;
      precedingEnd = Math.max(precedingEnd, node.range[1]);
    }
    const floor = precedingEnd === 0 ? 0 : lineEnd(this.text, precedingEnd);
    let start = lineStart(this.text, offset);
    while (start > floor) {
      const prevStart = lineStart(this.text, start - 1);
      const prevLine = this.text.slice(prevStart, start - 1).trim();
      if (!prevLine.startsWith('#')) break;
      start = prevStart;
    }
    return start;
  }
}

export function planConfigWriteback(
  originalText: string,
  updates: readonly DomainUpdate[],
  expected: Record<string, unknown>,
): string | undefined {
  let ast: AST.TOMLProgram;
  try {
    ast = parseTOML(originalText, { tomlVersion: '1.0' });
  } catch {
    return undefined;
  }
  const planner = new TomlWritebackPlanner(originalText, ast);
  for (const update of updates) {
    if (!planner.planDomain(update)) return undefined;
  }
  const planned = planner.apply();
  if (planned === undefined) return undefined;
  return verifyPlannedText(planned, expected) ? planned : undefined;
}
