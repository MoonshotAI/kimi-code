import type { Node as PMNode } from 'prosemirror-model';
import { closeHistory } from 'prosemirror-history';
import { TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import { docToText } from './documentCodec';
import { attachmentNode, composerSchema, linkNode, mentionNode, quoteNode } from './schema';
import { posToTextOffset, textOffsetToPos } from './positionMapping';
import type { AttachmentAttrs, MentionAttrs, QuoteAttrs } from './wireCodec';
import { createLinkAttrs, type LinkAttrs } from '../features/link/url';

function insertPillWithSpacing(
  state: EditorState,
  pill: PMNode,
  from: number,
  to: number,
  padBefore: (beforeChar: string) => boolean,
): Transaction {
  const text = docToText(state.doc);
  const startOffset = posToTextOffset(state.doc, from);
  const endOffset = posToTextOffset(state.doc, to);
  const beforeChar = startOffset > 0 ? text.charAt(startOffset - 1) : '';
  const afterChar = text.charAt(endOffset);
  const nodes: PMNode[] = [];
  if (padBefore(beforeChar)) nodes.push(composerSchema.text(' '));
  nodes.push(pill);
  if (afterChar === '' || !/\s/.test(afterChar)) nodes.push(composerSchema.text(' '));
  const tr = state.tr.replaceWith(from, to, nodes);
  tr.setSelection(TextSelection.create(tr.doc, from + nodes.reduce((size, node) => size + node.nodeSize, 0)));
  return tr.scrollIntoView();
}

const padAfterTriggerEscape = (beforeChar: string): boolean => beforeChar === '!' || beforeChar === '\\';
const padAfterNonWhitespace = (beforeChar: string): boolean => beforeChar !== '' && !/\s/.test(beforeChar);

export function buildMentionInsertion(
  state: EditorState,
  attrs: MentionAttrs,
  range?: { start: number; end: number },
): Transaction {
  if (range === undefined) {
    return insertPillWithSpacing(
      state,
      mentionNode(attrs),
      state.selection.to,
      state.selection.to,
      padAfterNonWhitespace,
    );
  }
  const from = textOffsetToPos(state.doc, range.start);
  const to = textOffsetToPos(state.doc, range.end);
  return insertPillWithSpacing(state, mentionNode(attrs), from, to, padAfterTriggerEscape);
}

export function buildLinkInsertion(
  state: EditorState,
  href: string,
  options?: { label?: string; from?: number; to?: number },
): { tr: Transaction; attrs: LinkAttrs } | null {
  const from = options?.from ?? state.selection.from;
  const to = options?.to ?? state.selection.to;
  const selected = to > from ? state.doc.textBetween(from, to, ' ').replace(/\s+/g, ' ').trim() : '';
  const label = options?.label ?? (selected !== '' ? selected : undefined);
  const attrs = createLinkAttrs(href, label);
  if (attrs === null) return null;
  return { tr: insertPillWithSpacing(state, linkNode(attrs), from, to, padAfterNonWhitespace), attrs };
}

export function buildTextRangeReplacement(state: EditorState, text: string, range: { start: number; end: number }): Transaction {
  const from = textOffsetToPos(state.doc, range.start);
  const to = textOffsetToPos(state.doc, range.end);
  const tr = state.tr.insertText(text, from, to);
  tr.setSelection(TextSelection.create(tr.doc, from + text.length));
  return closeHistory(tr.scrollIntoView());
}

export function buildAttachmentInsertion(
  state: EditorState,
  attrs: AttachmentAttrs,
  range?: { start: number; end: number },
): Transaction {
  const start = range ? range.start : posToTextOffset(state.doc, state.selection.from);
  const end = range ? range.end : posToTextOffset(state.doc, state.selection.to);
  const from = textOffsetToPos(state.doc, start);
  const to = textOffsetToPos(state.doc, end);
  return insertPillWithSpacing(state, attachmentNode(attrs), from, to, padAfterTriggerEscape);
}

export function buildAttachmentWithTextInsertion(
  state: EditorState,
  attrs: AttachmentAttrs,
  text: string,
  pos?: number,
): Transaction {
  const range = pos === undefined ? undefined : { start: pos, end: pos };
  return buildAttachmentInsertion(state, text.length > 0 ? { ...attrs, comment: text } : attrs, range);
}

export function buildQuoteInsertion(state: EditorState, attrs: QuoteAttrs, comment?: string): Transaction {
  const pill = quoteNode(comment !== undefined && comment.length > 0 ? { ...attrs, comment } : attrs);
  return insertPillWithSpacing(state, pill, state.selection.to, state.selection.to, padAfterNonWhitespace);
}
