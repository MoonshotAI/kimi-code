import { isApplePlatform } from './shortcutKeys';

export const TRANSCRIPT_SEARCH_DEBOUNCE_MS = 120;

export interface FindKeyEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
}

export interface ApplePlatformLike {
  (): boolean;
}


export function isFindKeyEvent(
  event: FindKeyEventLike,
  apple: boolean = isApplePlatform(),
): boolean {
  const findModifier = apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return (
    findModifier &&
    !event.altKey &&
    !event.shiftKey &&
    (event.code === 'KeyF' || event.key.toLowerCase() === 'f') &&
    !event.defaultPrevented
  );
}

const CASEFOLD_SUPPLEMENT = new Map<string, string>([
  ['ς', 'σ'],
  ['ß', 'ss'],
  ['ſ', 's'],
  ['ﬀ', 'ff'], ['ﬁ', 'fi'], ['ﬂ', 'fl'], ['ﬃ', 'ffi'], ['ﬄ', 'ffl'],
  ['ﬅ', 'st'], ['ﬆ', 'st'],
  ['ŉ', 'ʼn'],
  ['µ', 'μ'],
  ['K', 'k'],
  ['Å', 'å'],
  ['Ω', 'ω'],
]);

export type WhitespaceMode = 'collapse' | 'pre-line' | 'preserve';

export function whitespaceModeOf(computedWhiteSpace: string): WhitespaceMode {
  if (
    computedWhiteSpace === 'pre' ||
    computedWhiteSpace === 'pre-wrap' ||
    computedWhiteSpace === 'break-spaces'
  ) {
    return 'preserve';
  }
  if (computedWhiteSpace === 'pre-line') return 'pre-line';
  return 'collapse';
}

export function collapseWhitespaceWithMap(
  text: string,
  mode: WhitespaceMode,
): { text: string; map: number[] } {
  if (mode === 'preserve') {
    return { text, map: Array.from({ length: text.length }, (_, i) => i) };
  }
  const collapsible = mode === 'collapse' ? /[\t\n\f\r ]/ : /[\t ]/;
  let out = '';
  const map: number[] = [];
  let inRun = false;
  for (let i = 0; i < text.length; i++) {
    if (collapsible.test(text[i]!)) {
      if (!inRun) {
        out += ' ';
        map.push(i);
        inRun = true;
      }
    } else {
      out += text[i]!;
      map.push(i);
      inRun = false;
    }
  }
  return { text: out, map };
}

export function foldCaseWithMap(text: string): {
  folded: string;
  map: { start: number; length: number }[];
} {
  let folded = '';
  const map: { start: number; length: number }[] = [];
  let i = 0;
  for (const cp of text) {
    const lowered = cp.toLowerCase();
    const foldedCp = CASEFOLD_SUPPLEMENT.get(lowered) ?? lowered;
    folded += foldedCp;
    for (let j = 0; j < foldedCp.length; j++) map.push({ start: i, length: cp.length });
    i += cp.length;
  }
  return { folded, map };
}

export interface SegmentText {
  text: string;
  gapBefore: boolean;
}

export interface SegmentMatch {
  startSeg: number;
  startOffset: number;
  endSeg: number;
  endOffset: number;
}

export interface CompiledSearchQuery {
  readonly raw: string;
  readonly pattern: string;
}

export function compileSearchQuery(query: string): CompiledSearchQuery | null {
  if (query.length === 0) return null;
  const pattern = needlePattern(foldCaseWithMap(query).folded);
  if (pattern === null) return null;
  return { raw: query, pattern };
}

export interface CompiledSearchSegments {
  readonly haystack: string;
  readonly hasExpandedFold: boolean;
  readonly segments: readonly SegmentText[];
}

const BLOCK_SEP = '\u0000';

export function compileSearchSegments(segments: readonly SegmentText[]): CompiledSearchSegments {
  let haystack = '';
  let hasExpandedFold = false;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (i > 0 && seg.gapBefore) haystack += BLOCK_SEP;
    let folded = '';
    for (const cp of seg.text) {
      const lowered = cp.toLowerCase();
      const foldedCp = CASEFOLD_SUPPLEMENT.get(lowered) ?? lowered;
      if (foldedCp.length > 1 && foldedCp.length !== cp.length) hasExpandedFold = true;
      folded += foldedCp;
    }
    haystack += folded;
  }
  return { haystack, hasExpandedFold, segments };
}

export function countCompiledMatches(
  compiled: CompiledSearchSegments,
  query: CompiledSearchQuery | null,
  limit: number = MAX_MATCHES,
): { count: number; truncated: boolean } {
  if (query === null || compiled.haystack.length === 0 || limit <= 0) {
    return { count: 0, truncated: false };
  }
  if (compiled.hasExpandedFold) {
    let count = 0;
    for (const _ of matchSegmentsLazy(compiled.segments, query.raw)) {
      if (count >= limit) return { count, truncated: true };
      count += 1;
    }
    return { count, truncated: false };
  }
  const needleRe = new RegExp(query.pattern, 'g');
  let count = 0;
  while (needleRe.exec(compiled.haystack) !== null) {
    if (count >= limit) return { count, truncated: true };
    count += 1;
  }
  return { count, truncated: false };
}

export function* matchSegmentsLazy(
  segments: readonly SegmentText[],
  query: string,
): Generator<SegmentMatch, void, void> {
  if (query.length === 0 || segments.length === 0) return;
  const folds = segments.map((segment) => foldCaseWithMap(segment.text));
  let haystack = '';
  const segFoldStart: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (i > 0 && segments[i]!.gapBefore) haystack += BLOCK_SEP;
    segFoldStart[i] = haystack.length;
    haystack += folds[i]!.folded;
  }
  const pattern = needlePattern(foldCaseWithMap(query).folded);
  if (pattern === null) return;
  const needleRe = new RegExp(pattern, 'g');
  function locate(pos: number): number {
    let lo = 0;
    let hi = segFoldStart.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segFoldStart[mid]! <= pos) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }
  let prev: SegmentMatch | undefined;
  for (;;) {
    const m = needleRe.exec(haystack);
    if (m === null) return;
    const hit = m.index;
    const endPos = hit + m[0].length - 1;
    const startSeg = locate(hit);
    const endSeg = locate(endPos);
    const startMap = folds[startSeg]!.map[hit - segFoldStart[startSeg]!]!;
    const endMap = folds[endSeg]!.map[endPos - segFoldStart[endSeg]!]!;
    const match: SegmentMatch = {
      startSeg,
      startOffset: startMap.start,
      endSeg,
      endOffset: endMap.start + endMap.length,
    };
    if (
      prev !== undefined &&
      prev.startSeg === match.startSeg &&
      prev.startOffset === match.startOffset &&
      prev.endSeg === match.endSeg &&
      prev.endOffset === match.endOffset
    ) {
      continue;
    }
    prev = match;
    yield match;
  }
}

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

export function needlePattern(foldedQuery: string): string | null {
  const parts: string[] = [];
  let i = 0;
  while (i < foldedQuery.length) {
    const ws = /^\s+/.exec(foldedQuery.slice(i));
    if (ws !== null) {
      parts.push('\\s+');
      i += ws[0].length;
      continue;
    }
    const lit = /^[^\s]+/.exec(foldedQuery.slice(i))!;
    parts.push(lit[0].replaceAll(REGEX_SPECIALS, '\\$&'));
    i += lit[0].length;
  }
  return parts.length === 0 ? null : parts.join('');
}

const SKIP_SUBTREE_SELECTOR =
  'script, style, noscript, template, [inert], .top-sentinel, .history-navigation, [data-markstream-host-hidden="true"]';

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4',
  'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
  'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);
const INLINE_DISPLAYS = new Set([
  'inline', 'inline-block', 'inline-flex', 'inline-grid', 'inline-table',
  'contents', 'ruby',
]);

function isBlockLevel(el: Element, cache: WeakMap<Element, boolean>): boolean {
  const hit = cache.get(el);
  if (hit !== undefined) return hit;
  const block =
    BLOCK_TAGS.has(el.tagName) || !INLINE_DISPLAYS.has(getComputedStyle(el).display);
  cache.set(el, block);
  return block;
}

function blockAncestor(
  node: Node,
  root: Element | ShadowRoot,
  cache: WeakMap<Element, boolean>,
): Element | ShadowRoot {
  let el = node.parentElement;
  while (el !== null && el !== root && !isBlockLevel(el, cache)) {
    el = el.parentElement;
  }
  return el ?? root;
}

function isHiddenCodeEditor(el: Element): boolean {
  return (
    el instanceof HTMLElement &&
    el.classList.contains('code-editor-container') &&
    el.style.visibility === 'hidden'
  );
}

function hasVisibleEnhancedCode(fallback: Element): boolean {
  const container = fallback.closest('.code-block-container');
  if (container === null) return false;
  if (container.getAttribute('data-markstream-enhancement-state') === 'pending') return false;
  const diffs = container.querySelector('diffs-container');
  if (diffs === null || diffs.shadowRoot === null) return false;
  const enhanced = diffs.shadowRoot.querySelector('code[data-code], pre');
  if (enhanced === null || (enhanced.textContent ?? '').length === 0) return false;
  if (diffs.closest('[data-markstream-host-hidden="true"]') !== null) return false;
  const editorHost = diffs.closest<HTMLElement>('.code-editor-container');
  if (editorHost !== null && isHiddenCodeEditor(editorHost)) return false;
  return true;
}

export const MAX_MATCHES = 1000;

export function collectMatchRanges(
  root: Element,
  query: string,
  limit: number = MAX_MATCHES,
): { ranges: Range[]; truncated: boolean } {
  if (query.length === 0 || limit <= 0 || root.matches(SKIP_SUBTREE_SELECTOR) || isHiddenCodeEditor(root)) {
    return { ranges: [], truncated: false };
  }
  const doc = root.ownerDocument;
  const blockCache = new WeakMap<Element, boolean>();
  const wsModeCache = new WeakMap<Element, WhitespaceMode>();
  const segments: {
    text: string;
    gapBefore: boolean;
    node: Node;
    block: Element | ShadowRoot;
    wsMap: number[];
  }[] = [];
  let pendingGap = false;

  function pushTextNode(node: Node, boundary: Element | ShadowRoot): void {
    const raw = node.nodeValue ?? '';
    if (raw.length === 0) return;
    const parent = node.parentElement;
    if (parent === null) return;
    let mode = wsModeCache.get(parent);
    if (mode === undefined) {
      mode = whitespaceModeOf(getComputedStyle(parent).whiteSpace);
      wsModeCache.set(parent, mode);
    }
    let { text, map: wsMap } = collapseWhitespaceWithMap(raw, mode);
    if (text.length === 0) return;
    const block = blockAncestor(node, boundary, blockCache);
    const prev = segments.at(-1);
    const gapBefore = pendingGap || prev === undefined || prev.block !== block;
    if (!gapBefore && prev!.text.endsWith(' ') && text.startsWith(' ')) {
      text = text.slice(1);
      wsMap = wsMap.slice(1);
      if (text.length === 0) return;
    }
    segments.push({ text, gapBefore, node, block, wsMap });
    pendingGap = false;
  }

  function visitElement(el: Element, boundary: Element | ShadowRoot): void {
    if (el.matches(SKIP_SUBTREE_SELECTOR) || isHiddenCodeEditor(el)) return;
    if (el.matches('pre.code-pre-fallback') && hasVisibleEnhancedCode(el)) return;
    if (el.shadowRoot !== null) {
      pendingGap = true;
      walk(el.shadowRoot, el.shadowRoot);
      pendingGap = true;
      return;
    }
    if (el.matches('br, hr, wbr')) {
      pendingGap = true;
      return;
    }
    if (el.tagName === 'SLOT' && typeof (el as HTMLSlotElement).assignedNodes === 'function') {
      for (const assigned of (el as HTMLSlotElement).assignedNodes({ flatten: true })) {
        if (assigned.nodeType === Node.TEXT_NODE) {
          pushTextNode(assigned, boundary);
        } else if (assigned.nodeType === Node.ELEMENT_NODE) {
          visitElement(assigned as Element, boundary);
        }
      }
      return;
    }
    walk(el, boundary);
  }

  function walk(container: Element | ShadowRoot, boundary: Element | ShadowRoot): void {
    for (let child = container.firstChild; child !== null; child = child.nextSibling) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        visitElement(child as Element, boundary);
      } else if (child.nodeType === Node.TEXT_NODE) {
        pushTextNode(child, boundary);
      }
    }
  }

  walk(root, root);
  const ranges: Range[] = [];
  for (const match of matchSegmentsLazy(segments, query)) {
    const startSeg = segments[match.startSeg]!;
    const endSeg = segments[match.endSeg]!;
    const range = doc.createRange();
    range.setStart(startSeg.node, startSeg.wsMap[match.startOffset]!);
    range.setEnd(endSeg.node, endSeg.wsMap[match.endOffset - 1]! + 1);
    if (range.getClientRects().length === 0) continue;
    if (ranges.length >= limit) return { ranges, truncated: true };
    ranges.push(range);
  }
  return { ranges, truncated: false };
}

const HIGHLIGHT_ALL = 'kimi-transcript-search';
const HIGHLIGHT_CURRENT = 'kimi-transcript-search-current';

type HighlightRegistryLike = { set(name: string, highlight: unknown): void; delete(name: string): void };
type HighlightInstanceLike = { add(range: Range): void };

function highlightsRegistry(): HighlightRegistryLike | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  return css?.highlights ?? null;
}

export function setSearchHighlights(ranges: Range[], currentIndex: number): void {
  const registry = highlightsRegistry();
  const HighlightCtor = (
    globalThis as { Highlight?: new () => HighlightInstanceLike }
  ).Highlight;
  if (!registry || !HighlightCtor) return;
  if (ranges.length === 0) {
    clearSearchHighlights();
    return;
  }
  const all = new HighlightCtor();
  for (const range of ranges) all.add(range);
  registry.set(HIGHLIGHT_ALL, all);
  const current = ranges[currentIndex];
  if (current !== undefined) {
    const currentHighlight = new HighlightCtor();
    currentHighlight.add(current);
    registry.set(HIGHLIGHT_CURRENT, currentHighlight);
  } else {
    registry.delete(HIGHLIGHT_CURRENT);
  }
}

export function clearSearchHighlights(): void {
  const registry = highlightsRegistry();
  registry?.delete(HIGHLIGHT_ALL);
  registry?.delete(HIGHLIGHT_CURRENT);
}
