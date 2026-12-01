import type { EditorView } from 'prosemirror-view';
import { composerSchema } from '../../model/schema';
import { getLinkTitleResolver } from './resolver';
import { createLinkAttrs, type LinkAttrs } from './url';

export function updateLinkPill(view: EditorView, pill: HTMLElement, next: LinkAttrs | null): boolean {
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
  const applied = reResolve ? createLinkAttrs(next.href)! : next;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, applied));
  const resolver = getLinkTitleResolver();
  if (!reResolve || resolver === undefined) return true;
  void resolver(applied.href).then((label) => {
    if (label === null) return;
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
