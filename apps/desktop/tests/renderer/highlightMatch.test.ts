import { describe, expect, it } from 'vitest';
import { splitSearchMatches } from '../../src/renderer/lib/highlightMatch';

describe('splitSearchMatches', () => {
  it('matches case-insensitively and preserves the original casing', () => {
    expect(splitSearchMatches('Claude Sonnet', 'sonnet')).toEqual([
      { text: 'Claude ', match: false },
      { text: 'Sonnet', match: true },
    ]);
    expect(splitSearchMatches('claude sonnet', 'SONNET')).toEqual([
      { text: 'claude ', match: false },
      { text: 'sonnet', match: true },
    ]);
  });

  it('splits every occurrence including adjacent ones', () => {
    expect(splitSearchMatches('Kimi k2 and Kimi k1', 'kimi')).toEqual([
      { text: 'Kimi', match: true },
      { text: ' k2 and ', match: false },
      { text: 'Kimi', match: true },
      { text: ' k1', match: false },
    ]);
    expect(splitSearchMatches('aaaa', 'aa')).toEqual([
      { text: 'aa', match: true },
      { text: 'aa', match: true },
    ]);
  });

  it('trims surrounding whitespace from the query', () => {
    expect(splitSearchMatches('GPT-5', '  gpt  ')).toEqual([
      { text: 'GPT', match: true },
      { text: '-5', match: false },
    ]);
  });

  it('matches regexp metacharacters literally', () => {
    expect(splitSearchMatches('a.*b and axb', '.*')).toEqual([
      { text: 'a', match: false },
      { text: '.*', match: true },
      { text: 'b and axb', match: false },
    ]);
    expect(splitSearchMatches('model (v2) [beta]', '(v2)')).toEqual([
      { text: 'model ', match: false },
      { text: '(v2)', match: true },
      { text: ' [beta]', match: false },
    ]);
    expect(splitSearchMatches('model (v2) [beta]', '[beta]')).toEqual([
      { text: 'model (v2) ', match: false },
      { text: '[beta]', match: true },
    ]);
    expect(splitSearchMatches('C:\\Users\\me', '\\Users\\')).toEqual([
      { text: 'C:', match: false },
      { text: '\\Users\\', match: true },
      { text: 'me', match: false },
    ]);
    expect(splitSearchMatches('a+b?^${}|', '+b?^${}|')).toEqual([
      { text: 'a', match: false },
      { text: '+b?^${}|', match: true },
    ]);
    expect(splitSearchMatches('axb', '.*')).toEqual([{ text: 'axb', match: false }]);
  });

  it('returns a single unmatched segment for an empty or whitespace-only query', () => {
    expect(splitSearchMatches('hello', '')).toEqual([{ text: 'hello', match: false }]);
    expect(splitSearchMatches('hello', '   \t\n ')).toEqual([{ text: 'hello', match: false }]);
  });

  it('matches Chinese text', () => {
    expect(splitSearchMatches('新建会话与新建项目', '新建')).toEqual([
      { text: '新建', match: true },
      { text: '会话与', match: false },
      { text: '新建', match: true },
      { text: '项目', match: false },
    ]);
  });

  it('keeps emoji surrogate pairs intact', () => {
    expect(splitSearchMatches('🚀 release 🚀', '🚀')).toEqual([
      { text: '🚀', match: true },
      { text: ' release ', match: false },
      { text: '🚀', match: true },
    ]);
    expect(splitSearchMatches('😀ok', '\uD83D')).toEqual([{ text: '😀ok', match: false }]);
  });

  it('returns a single unmatched segment when nothing matches', () => {
    expect(splitSearchMatches('Anthropic', 'openai')).toEqual([{ text: 'Anthropic', match: false }]);
  });

  it('handles empty text', () => {
    expect(splitSearchMatches('', 'kimi')).toEqual([{ text: '', match: false }]);
    expect(splitSearchMatches('', '')).toEqual([{ text: '', match: false }]);
  });
});
