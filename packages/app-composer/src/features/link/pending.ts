import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';

export interface PendingLinkText {
  from: number;
  to: number;
  href: string;
  text: string;
}

type PendingLinkTexts = ReadonlyMap<number, PendingLinkText>;
type PendingLinkMeta = { add: number; link: PendingLinkText } | { remove: number };

const pendingLinkTextKey = new PluginKey<PendingLinkTexts>('pendingLinkText');
let nextPendingLinkId = 1;

export function createPendingLinkTextPlugin(): Plugin<PendingLinkTexts> {
  return new Plugin<PendingLinkTexts>({
    key: pendingLinkTextKey,
    state: {
      init: () => new Map(),
      apply(tr, value) {
        const meta = tr.getMeta(pendingLinkTextKey) as PendingLinkMeta | undefined;
        if (!tr.docChanged && meta === undefined) return value;
        const next = new Map<number, PendingLinkText>();
        for (const [id, link] of value) {
          const from = tr.mapping.map(link.from, 1);
          const to = tr.mapping.map(link.to, -1);
          if (to - from === link.text.length) next.set(id, { ...link, from, to });
        }
        if (meta !== undefined && 'add' in meta) next.set(meta.add, meta.link);
        if (meta !== undefined && 'remove' in meta) next.delete(meta.remove);
        return next;
      },
    },
  });
}

export function trackPendingLinkText(tr: Transaction, href: string, text: string): number {
  const from = tr.selection.from;
  tr.insertText(text);
  const id = nextPendingLinkId++;
  tr.setMeta(pendingLinkTextKey, { add: id, link: { from, to: from + text.length, href, text } } satisfies PendingLinkMeta);
  return id;
}

export function takePendingLinkText(state: EditorState, id: number): { link: PendingLinkText | null; tr: Transaction } | null {
  const link = pendingLinkTextKey.getState(state)?.get(id);
  if (link === undefined) return null;
  const tr = state.tr.setMeta(pendingLinkTextKey, { remove: id } satisfies PendingLinkMeta);
  const intact = state.doc.textBetween(link.from, link.to, '\n', '\uFFFC') === link.text;
  return { link: intact ? link : null, tr };
}
