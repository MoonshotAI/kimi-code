import { describe, expect, it } from 'vitest';
import {
  classifyMentionHref,
  decodeThreadMention,
  mayContainThreadLink,
  parseMentionLinks,
  serializeMention,
} from '../../../../src/renderer/editor/model';

describe('thread mention codec', () => {
  it('serializes, classifies, decodes, and parses thread mentions', () => {
    const wire = serializeMention({
      kind: 'thread',
      name: 'Backend API',
      path: 'thread_api_1',
    });
    expect(wire).toBe('[Backend API](kimi-code://threads/thread_api_1)');
    expect(mayContainThreadLink(wire)).toBe(true);
    expect(classifyMentionHref('kimi-code://threads/thread_api_1')).toBe('thread');
    expect(decodeThreadMention('kimi-code://threads/thread_api_1')).toBe('thread_api_1');

    const matches = parseMentionLinks(`Please sync with ${wire} now`);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.attrs).toEqual({
      kind: 'thread',
      name: 'Backend API',
      path: 'thread_api_1',
    });
  });
});
