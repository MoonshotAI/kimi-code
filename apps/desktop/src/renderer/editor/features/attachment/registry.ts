import type { Node as PMNode } from 'prosemirror-model';
import { composerSchema, type AttachmentAttrs } from '../../model';

export {
  attachmentKeyFor,
  newAttId,
  normalizeAttachmentPath,
  serializableAttachmentEntry,
  type AttachmentEntry,
} from './entry';

export function orderedDocAttachments(doc: PMNode): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  doc.descendants((node) => {
    if (node.type !== composerSchema.nodes.attachment) return true;
    const attId = (node.attrs as AttachmentAttrs).attId;
    if (!seen.has(attId)) {
      seen.add(attId);
      ordered.push(attId);
    }
    return false;
  });
  return ordered;
}
