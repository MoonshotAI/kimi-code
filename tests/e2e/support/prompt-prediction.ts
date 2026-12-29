import type { FakeModel, ModelRequest } from '@moonshot-ai/testkit/model';
import { expect } from '@playwright/test';

type RequestBody = Readonly<Record<string, unknown>> & { readonly messages: readonly unknown[] };

const PREDICTION_ONLY = new Set(['response_format', 'max_completion_tokens']);

function changedParts(before: ModelRequest, after: ModelRequest, except: ReadonlySet<string>): string[] {
  const [was, is] = [before.body, after.body].map((body) => body as RequestBody) as [RequestBody, RequestBody];
  const fields = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((name) => name !== 'messages' && !except.has(name));
  return [
    ...fields.filter((name) => JSON.stringify(was[name]) !== JSON.stringify(is[name])),
    ...was.messages.flatMap((message, index) => (JSON.stringify(message) === JSON.stringify(is.messages[index]) ? [] : [`messages[${String(index)}]`])),
  ];
}

export function expectPredictionsKeepThePrefix(model: FakeModel, order: readonly ('main' | 'prediction')[]): void {
  const requests = model.requests();
  expect(requests.map((request) => request.lane), '每个结束的回合只预测一次，回合中途和被打断后都不多发').toEqual(order);
  let main: ModelRequest | undefined;
  for (const request of requests) {
    const predicts = request.lane === 'prediction';
    if (main !== undefined) {
      expect(changedParts(main, request, predicts ? PREDICTION_ONLY : new Set()), `请求 #${String(request.index)} 的模型设置、工具和历史都接着主请求 #${String(main.index)}，供应商才读得到缓存`).toEqual([]);
    }
    if (!predicts) main = request;
  }
  for (const entry of model.promptCache()) {
    if (entry.break?.detail.includes('response_format') === true) model.allowCacheBreak(entry.request, 'Only the prediction asks for a structured reply');
  }
}
