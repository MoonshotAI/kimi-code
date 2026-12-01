import { describe, expect, it } from 'bun:test';

import { KnowledgeInjection } from '#/agent/knowledge/knowledgeInjection';
import type {
  IAgentKnowledgeService,
  KnowledgeEntry,
  KnowledgeSearchResult,
} from '#/agent/knowledge/knowledge';
import type { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';

type SearchCall = {
  readonly query: string;
  readonly scopePath: string | undefined;
  readonly tags: readonly string[];
};

function entry(title: string, content = `${title} body`): KnowledgeEntry {
  return {
    id: title,
    category: 'coding-style',
    title,
    content,
    tags: [],
    scope: null,
    confidence: 1,
    source: 'human',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function harness(
  text: string | readonly ContextMessage[],
  entryContent?: string,
): {
  readonly inject: (lastDisclosure?: readonly string[]) => {
    readonly content: string | undefined;
    readonly disclosure: readonly string[] | undefined;
  };
  readonly calls: SearchCall[];
  readonly dispose: () => void;
} {
  const calls: SearchCall[] = [];
  const knowledge = {
    search(query: string, scopePath?: string, tags?: string[]) {
      calls.push({ query, scopePath, tags: tags ?? [] });
      const result: KnowledgeSearchResult = {
        entry: entry('lint', entryContent),
        relevance: 1,
        match_source: [],
      };
      return [result];
    },
  } as unknown as IAgentKnowledgeService;
  let provider: ContextInjectionProvider<readonly string[]> | undefined;
  const reminders = {
    register(_id: string, registered: ContextInjectionProvider<readonly string[]>) {
      provider = registered;
      return { dispose() {} };
    },
  } as unknown as IAgentReminderService;
  const messages: ContextMessage[] =
    typeof text === 'string'
      ? [{ role: 'user', content: [{ type: 'text', text }], toolCalls: [] }]
      : [...text];
  const contextMemory = {
    get: () => messages,
  } as unknown as IAgentContextMemoryService;

  const injection = new KnowledgeInjection(knowledge, reminders, contextMemory);

  return {
    calls,
    dispose: () => {
      injection.dispose();
    },
    inject: (lastDisclosure) => {
      const result = provider?.({
        injectedPositions: [],
        lastInjectedAt: null,
        lastDisclosure,
        isNewTurn: true,
      });
      if (result === undefined) return { content: undefined, disclosure: undefined };
      if (typeof result === 'string') return { content: result, disclosure: undefined };
      if ('content' in result && typeof result.content === 'string') {
        return { content: result.content, disclosure: result.disclosure };
      }
      return { content: undefined, disclosure: undefined };
    },
  };
}

describe('knowledge injection disclosure', () => {
  it('deduplicates and caps the disclosure carried by an injection', () => {
    const entries = [entry('a'), entry('b')];
    const knowledge = {
      search: () => entries.map((value) => ({ entry: value, relevance: 1, match_source: [] })),
    } as unknown as IAgentKnowledgeService;
    let provider: ContextInjectionProvider<readonly string[]> | undefined;
    const reminders = {
      register(_id: string, registered: ContextInjectionProvider<readonly string[]>) {
        provider = registered;
        return { dispose() {} };
      },
    } as unknown as IAgentReminderService;
    const messages: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'check src/app.ts' }], toolCalls: [] },
    ];
    const contextMemory = {
      get: () => messages,
    } as unknown as IAgentContextMemoryService;
    const injection = new KnowledgeInjection(knowledge, reminders, contextMemory);

    try {
      const already = Array.from({ length: 200 }, (_, index) => `old-${index}`);
      already.push('old-0');
      const result = provider?.({
        injectedPositions: [],
        lastInjectedAt: null,
        lastDisclosure: already,
        isNewTurn: true,
      }) as { disclosure: readonly string[] } | undefined;

      const disclosure = result?.disclosure ?? [];
      expect(new Set(disclosure).size).toBe(disclosure.length);
      expect(disclosure.length).toBeLessThanOrEqual(64);
      expect(disclosure.at(-2)).toBe('a');
      expect(disclosure.at(-1)).toBe('b');
    } finally {
      injection.dispose();
    }
  });
});

describe('knowledge injection signal extraction', () => {
  it('scopes the search to a path named in the prompt', () => {
    const test = harness('please review packages/agent-core-v2/src/index.ts');
    expect(test.inject().content).toContain('1. [coding-style] lint');
    expect(test.calls[0]?.scopePath).toBe('packages/agent-core-v2/src/index.ts');
  });

  it('ignores injected system-reminder messages when extracting signals', () => {
    const test = harness([
      {
        role: 'user',
        content: [{ type: 'text', text: 'check packages/agent-core-v2/src/index.ts' }],
        toolCalls: [],
        origin: { kind: 'user' },
      },
      {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>\nToday is 2026-11-29. Ignore docs/stale.md\n</system-reminder>' }],
        toolCalls: [],
        origin: { kind: 'injection', variant: 'date_change' },
      },
    ]);
    const injected = test.inject();
    expect(injected.content).toContain('Reference data only');
    expect(test.calls[0]?.scopePath).toBe('packages/agent-core-v2/src/index.ts');
  });

  it('preserves multi-line entry content and deduplicates via disclosure', () => {
    const test = harness('check src/app.ts', 'First line rule.\nSecond line detail.');
    const first = test.inject();
    expect(first.content).toContain('First line rule.');
    expect(first.content).toContain('Second line detail.');
    expect(first.disclosure).toEqual(['lint']);

    const second = test.inject(first.disclosure);
    expect(second.content).toBeUndefined();
  });

  it('keeps the path when trailing punctuation follows it', () => {
    const test = harness('see `src/app/bootstrap.ts`.');
    test.inject();
    expect(test.calls[0]?.scopePath).toBe('src/app/bootstrap.ts');
  });

  it('does not treat a bare extension as a path', () => {
    const test = harness('which files end with .ts here');
    test.inject();
    expect(test.calls[0]?.scopePath).toBeUndefined();
  });

  it('reports no scope for prose without a file name', () => {
    const test = harness('explain the retry policy');
    test.inject();
    expect(test.calls[0]?.scopePath).toBeUndefined();
    expect(test.calls[0]?.query).toBe('explain the retry policy');
  });

  it('reports the first path when several appear', () => {
    const test = harness('a.ts and b.md');
    test.inject();
    expect(test.calls[0]?.scopePath).toBe('a.ts');
  });

  it('keeps the full extension of a tsx or jsx file', () => {
    const test = harness('src/app.tsx');
    test.inject();
    expect(test.calls[0]?.scopePath).toBe('src/app.tsx');
  });

  it('stops at the file name when a backup suffix follows it', () => {
    const test = harness('restore config.json.bak next');
    test.inject();
    expect(test.calls[0]?.scopePath).toBe('config.json');
  });

  it('does not read a file name out of the middle of a word', () => {
    const test = harness('ja.jss_');
    test.inject();
    expect(test.calls[0]?.scopePath).toBeUndefined();
  });

  it('scans a large prompt in linear time', () => {
    const startedAt = performance.now();
    const test = harness(`${'x'.repeat(400_000)} src/main.ts`);
    test.inject();
    const elapsed = performance.now() - startedAt;
    expect(test.calls[0]?.scopePath).toBe('src/main.ts');
    expect(elapsed).toBeLessThan(250);
  });

  it('scans a dot-dense prompt in linear time', () => {
    const startedAt = performance.now();
    const test = harness('a.'.repeat(200_000));
    test.inject();
    expect(performance.now() - startedAt).toBeLessThan(250);
  });

  it('agrees with a straightforward scan on random text', () => {
    const extensions = ['tsx', 'ts', 'js', 'jsx', 'json', 'rs', 'vue', 'md'];
    const isWord = (ch: string | undefined): boolean => /^[A-Za-z0-9_]$/.test(ch ?? '');
    const isPath = (ch: string | undefined): boolean => /^[\w./\\-]$/.test(ch ?? '');
    const reference = (text: string): string | undefined => {
      let runStart = 0;
      for (let index = 0; index <= text.length; index += 1) {
        if (index < text.length && isPath(text[index])) continue;
        const run = text.slice(runStart, index);
        let best: number | undefined;
        for (let offset = 1; offset < run.length; offset += 1) {
          if (run[offset] !== '.') continue;
          for (const extension of extensions) {
            if (!run.startsWith(extension, offset + 1)) continue;
            const end = offset + 1 + extension.length;
            if (end !== run.length && isWord(run[end])) continue;
            best = end;
          }
        }
        if (best !== undefined) return run.slice(0, best);
        runStart = index + 1;
      }
      return undefined;
    };

    const alphabet = ['a', 't', 's', 'x', 'j', 'o', 'n', 'r', 'v', 'u', 'e', 'm', 'd', 'b'];
    const separators = ['.', '/', '\\', '-', '_', ' ', '1', '中'];
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let round = 0; round < 400; round += 1) {
      const length = next() % 24;
      let text = '';
      for (let index = 0; index < length; index += 1) {
        const pool = next() % 3 === 0 ? separators : alphabet;
        text += pool[next() % pool.length];
      }
      const test = harness(text);
      test.inject();
      expect({ text, scopePath: test.calls[0]?.scopePath }).toEqual({
        text,
        scopePath: reference(text),
      });
    }
  });
});
