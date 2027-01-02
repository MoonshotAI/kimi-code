import { describe, expect, it, vi } from 'vitest';
import { setKaTeXWorker, clearKaTeXWorker } from 'markstream-vue';
import { ensureMarkdownWorkers } from './markdownWorkers';

vi.mock('markstream-vue', () => ({
  setKaTeXWorker: vi.fn(),
  clearKaTeXWorker: vi.fn(),
}));
vi.mock('markstream-vue/workers/katexRenderer.worker?worker&type=module', () => ({
  default: class FakeKatexWorker {},
}));

vi.hoisted(() => {
  vi.stubGlobal('Worker', class {});
});

describe('ensureMarkdownWorkers', () => {
  it('registers the KaTeX worker on module evaluation (before any explicit call)', () => {
    expect(vi.mocked(setKaTeXWorker)).toHaveBeenCalledTimes(1);
  });

  it('creates the shared KaTeX worker exactly once across repeated calls', () => {
    ensureMarkdownWorkers();
    ensureMarkdownWorkers();
    ensureMarkdownWorkers();

    expect(vi.mocked(setKaTeXWorker)).toHaveBeenCalledTimes(1);
  });

  it('passes a worker instance to the registrar', () => {
    ensureMarkdownWorkers();

    expect(vi.mocked(setKaTeXWorker).mock.calls[0]?.[0]).toBeDefined();
  });

  it('never tears the worker down on (re)mount', () => {
    ensureMarkdownWorkers();

    expect(vi.mocked(clearKaTeXWorker)).not.toHaveBeenCalled();
  });
});
