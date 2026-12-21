import type { FakeModel, ModelRequest, PromptCacheEntry } from '@moonshot-ai/testkit/model';
import { expect } from '@playwright/test';

export function expectCompactionChain(model: FakeModel, steps: readonly ('main' | 'compaction' | 'rebuilt')[]): void {
  const entries = model.promptCache().filter(entry => entry.role === 'main' || entry.role === 'compaction');
  expect(entries.map(entry => entry.role), '压缩必须发生在指定步骤，不能提前、推迟或多跑一次').toEqual(steps.map(step => step === 'rebuilt' ? 'main' : step));
  let previous: PromptCacheEntry | undefined;
  for (const [index, entry] of entries.entries()) {
    expect(entry.rejected, '正常路径上没有拒绝请求').toBe(false);
    expect(entry.baseline, '同一协议、模型和缓存键下，每一步对照最近一次主请求').toBe(previous?.request);
    const rebuilt = steps[index] === 'rebuilt';
    expect(entry.break?.part, '只有成功压缩后的第一次主请求允许重建历史').toBe(rebuilt ? 'history' : undefined);
    expect(entry.explanation, '历史断点必须来自压缩').toBe(rebuilt ? 'the history restarts after compaction' : undefined);
    if (previous && !rebuilt) {
      expect(entry.reusedTokens, '摘要请求和连续追问至少复用上一主请求的完整前缀').toBeGreaterThanOrEqual(previous.totalTokens);
    }
    if (entry.role === 'main') previous = entry;
  }
}

export function expectSummary(request: ModelRequest, current: string, obsolete: readonly string[] = []): void {
  expect(request.texts('user').join('\n'), '摘要进入用户消息').toContain(current);
  expect(request.rawBody.split(current).length - 1, '当前摘要在整份请求里只出现一次').toBe(1);
  for (const text of obsolete) {
    expect(request.rawBody.includes(text), '被替换的摘要、旧回答和旧工具结果不得回流').toBe(false);
  }
}

export function expectTrailingStub(request: ModelRequest): void {
  const calls = request.view.messages.flatMap(message => message.calls);
  const result = request.view.messages.filter(message => message.role === 'tool').at(-1);
  expect(calls.at(-1)?.id, '末次调用必须带有非空标识').toBeTruthy();
  expect(calls.at(-1)?.name, '压缩包含最后一条读取调用').toBe('Read');
  expect(result?.callId, '压缩占位结果属于最后一条读取调用').toBe(calls.at(-1)?.id);
  expect(result?.text, '压缩只为最后的读取调用发占位结果').toBe('[Tool result omitted for compaction]');
}
