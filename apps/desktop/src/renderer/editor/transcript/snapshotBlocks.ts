import { splitInlineSegments, splitQuoteBlocks, type ComposerDocumentSnapshot, type ComposerTextBlock, type InlineSegment, type MentionAttrs, type AttachmentAttrs, type BrowserReferenceAttrs, type PastedTextAttrs } from '../model';
import type { LinkAttrs } from '../features/link/url';

export type ComposerRenderBlock =
  | Extract<ComposerTextBlock, { type: 'quote' | 'sep' }>
  | { type: 'inline'; text: string; segments: Exclude<InlineSegment, { type: 'quote' }>[]; annotation?: boolean };

export function resolveComposerRenderBlocks(text: string, snapshot?: ComposerDocumentSnapshot): ComposerRenderBlock[] {
  if (snapshot !== undefined) return snapshotRenderBlocks(snapshot);
  return splitQuoteBlocks(text).map((block) => {
    if (block.type === 'quote' && !block.source) {
      const segments = splitInlineSegments(block.text);
      const segment = segments[0];
      if (segments.length === 1 && segment?.type === 'attachment') {
        return {
          type: 'inline' as const,
          text: block.text,
          annotation: true,
          segments: [{ ...segment, attrs: { ...segment.attrs, comment: block.comment } }],
        };
      }
    }
    if (block.type !== 'inline') return block;
    return {
      type: 'inline' as const,
      text: block.text,
      segments: splitInlineSegments(block.text).map((segment) =>
        segment.type === 'quote' || segment.type === 'pasted-text'
          ? { type: 'text' as const, value: segment.attrs.text }
          : segment,
      ),
    };
  });
}

export function composerSepTouchesQuote(blocks: readonly ComposerRenderBlock[], index: number): boolean {
  const prev = blocks[index - 1];
  const next = blocks[index + 1];
  return (
    prev?.type === 'quote' ||
    next?.type === 'quote' ||
    (prev?.type === 'inline' && prev.annotation === true) ||
    (next?.type === 'inline' && next.annotation === true)
  );
}

export function snapshotRenderBlocks(snapshot: ComposerDocumentSnapshot): ComposerRenderBlock[] {
  const blocks: ComposerRenderBlock[] = [];
  for (const [index, paragraph] of (snapshot.doc.content ?? []).entries()) {
    if (index > 0) blocks.push({ type: 'sep', text: '\n' });
    let segments: Exclude<InlineSegment, { type: 'quote' }>[] = [];
    const flush = (): void => {
      const only = segments.length === 1 ? segments[0] : undefined;
      if (segments.length > 0) blocks.push({ type: 'inline', text: '', segments, ...(only?.type === 'attachment' && only.attrs.comment ? { annotation: true } : {}) });
      segments = [];
    };
    for (const node of paragraph.content ?? []) {
      if (node.type === 'text') segments.push({ type: 'text', value: node.text ?? '' });
      else if (node.type === 'mention') segments.push({ type: 'mention', attrs: node.attrs as unknown as MentionAttrs, rawDest: typeof node.attrs?.['rawDest'] === 'string' ? node.attrs['rawDest'] : '' });
      else if (node.type === 'attachment') segments.push({ type: 'attachment', attrs: node.attrs as unknown as AttachmentAttrs, rawDest: '' });
      else if (node.type === 'browser_reference') segments.push({ type: 'browser-reference', attrs: node.attrs as unknown as BrowserReferenceAttrs, rawDest: '' });
      else if (node.type === 'pasted_text') segments.push({ type: 'pasted-text', attrs: node.attrs as unknown as PastedTextAttrs, rawDest: '' });
      else if (node.type === 'link') segments.push({ type: 'link', attrs: node.attrs as unknown as LinkAttrs, rawDest: '' });
      else if (node.type === 'quote') {
        flush();
        blocks.push({ type: 'quote', text: node.attrs?.['text'] as string, comment: node.attrs?.['comment'] as string | undefined, source: node.attrs?.['source'] as string | undefined });
      }
    }
    flush();
  }
  return blocks;
}
