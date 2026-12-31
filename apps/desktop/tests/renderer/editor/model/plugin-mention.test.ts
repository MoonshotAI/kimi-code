import { describe, expect, it } from 'vitest';
import {
  classifyMentionHref,
  composerSchema,
  docToText,
  parseMentionLinks,
  serializeMention,
  textToDoc,
  type MentionAttrs,
} from '../../../../src/renderer/editor/model';

describe('plugin mention Markdown serialization and revival', () => {
  it('serializes plugin mentions as standard kimi-code://plugins/<pluginId>/<itemId> Markdown links', () => {
    const md = serializeMention({
      kind: 'plugin',
      name: 'Task #42: Auth Flow',
      path: 'kimi-code://plugins/acme-board/task-42',
    });
    expect(md).toBe('[Task #42: Auth Flow](kimi-code://plugins/acme-board/task-42)');
    expect(classifyMentionHref('kimi-code://plugins/acme-board/task-42')).toBe('plugin');
  });

  it('parses and revives plugin mention links back into mention nodes cleanly', () => {
    const text = 'Please implement [Task #42](kimi-code://plugins/acme-board/task-42) next.';
    const links = parseMentionLinks(text);
    expect(links).toHaveLength(1);
    expect(links[0]?.attrs).toEqual({
      kind: 'plugin',
      name: 'Task #42',
      path: 'kimi-code://plugins/acme-board/task-42',
    });

    const doc = textToDoc(text, { reviveMentions: true });
    const foundMentions: MentionAttrs[] = [];
    doc.descendants((node) => {
      if (node.type === composerSchema.nodes.mention) {
        foundMentions.push(node.attrs as MentionAttrs);
      }
    });
    expect(foundMentions).toEqual([
      {
        kind: 'plugin',
        name: 'Task #42',
        path: 'kimi-code://plugins/acme-board/task-42',
      },
    ]);

    expect(docToText(doc)).toBe(text);
  });
});
