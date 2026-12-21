import { describe, expect, it } from 'vitest';
import { summarizeThinking } from '../src/lib/thinkingSummary';

describe('summarizeThinking', () => {
  it('returns an empty string for blank input', () => {
    expect(summarizeThinking('')).toBe('');
    expect(summarizeThinking('   \n\t  ')).toBe('');
  });

  it('prefers a leading bold or heading title', () => {
    expect(summarizeThinking('**Checking fork icon usage**\nLet me search the repo first.')).toBe(
      'Checking fork icon usage',
    );
    expect(summarizeThinking('**排查图标用法**：先搜索代码库。')).toBe('排查图标用法');
    expect(summarizeThinking('## Inspect current branch\nRun git status.')).toBe('Inspect current branch');
  });

  it('takes the first sentence and strips markdown decorations', () => {
    expect(
      summarizeThinking('The user wants to replace the `fork` icon in **settings**. Let me search the codebase.'),
    ).toBe('The user wants to replace the fork icon in settings.');
    expect(summarizeThinking('\n\n1. Check `git status` and recent commits\n2. Read icons')).toBe(
      'Check git status and recent commits',
    );
    expect(summarizeThinking('我先查一下 fork 图标当前用的是什么。然后再看候选图标。')).toBe(
      '我先查一下 fork 图标当前用的是什么。',
    );
  });

  it('does not split on dots inside filenames or lowercase abbreviations', () => {
    expect(summarizeThinking('Check ThinkingBlock.vue and e.g. the icon registry. Then edit.')).toBe(
      'Check ThinkingBlock.vue and e.g. the icon registry.',
    );
  });

  it('keeps the next sentence when the opening sentence is a short filler', () => {
    expect(summarizeThinking('好的。我先看一下当前仓库的分支。然后再改代码。')).toBe(
      '好的。我先看一下当前仓库的分支。',
    );
  });

  it('caps very long single sentences with an ellipsis', () => {
    const long = 'a'.repeat(140);
    const summary = summarizeThinking(long);
    expect(summary).toHaveLength(121);
    expect(summary.endsWith('…')).toBe(true);
  });
});
