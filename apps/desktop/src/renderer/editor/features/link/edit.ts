import type { EditorView } from 'prosemirror-view';
import { composerSchema } from '../../model/schema';
import type { LinkTitleResolver } from './metadata';
import { boundLinkLabel, createLinkAttrs, parseHttpUrl, type LinkAttrs } from './url';

export function updateLinkPill(
  view: EditorView,
  pill: HTMLElement,
  next: LinkAttrs | null,
  resolveLinkTitle?: LinkTitleResolver,
): boolean {
  let pos: number;
  try {
    pos = view.posAtDOM(pill, 0);
  } catch {
    return false;
  }
  const node = view.state.doc.nodeAt(pos);
  if (node?.type !== composerSchema.nodes.link) return false;
  if (next === null) {
    view.dispatch(view.state.tr.replaceWith(pos, pos + node.nodeSize, composerSchema.text((node.attrs as LinkAttrs).href)));
    return true;
  }
  const previous = node.attrs as LinkAttrs;
  const reResolve = next.customLabel !== true && next.href !== previous.href;
  const applied = reResolve
    ? createLinkAttrs(next.href)
    : parseHttpUrl(next.href) === null || next.label.trim() === ''
      ? null
      : { ...next, label: boundLinkLabel(next.label.trim()) };
  if (applied === null) return false;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, applied));
  if (!reResolve || resolveLinkTitle === undefined) return true;
  void resolveLinkTitle(applied.href).then((rawLabel) => {
    if (view.isDestroyed || rawLabel === null) return;
    const trimmed = rawLabel.replace(/\s+/g, ' ').trim();
    if (trimmed === '') return;
    const label = boundLinkLabel(trimmed);
    let currentPos: number;
    try {
      currentPos = view.posAtDOM(pill, 0);
    } catch {
      return;
    }
    const current = view.state.doc.nodeAt(currentPos);
    if (current?.type !== composerSchema.nodes.link) return;
    const attrs = current.attrs as LinkAttrs;
    if (attrs.href !== applied.href || attrs.label !== applied.label || attrs.customLabel === true) return;
    view.dispatch(view.state.tr.setNodeMarkup(currentPos, undefined, { ...attrs, label }).setMeta('addToHistory', false));
  }).catch(() => {});
  return true;
}

export function parseEditedLink(href: string, label: string): LinkAttrs | null {
  return createLinkAttrs(href.trim(), label.trim());
}
