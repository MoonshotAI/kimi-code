import type { FakeModel, ModelRequest } from '@moonshot-ai/testkit/model';
import { expect } from '@playwright/test';

type RequestBody = Readonly<Record<string, unknown>> & { readonly messages: readonly unknown[] };

const PREDICTION_ONLY = new Set(['response_format', 'max_completion_tokens']);

function changedParts(main: ModelRequest, prediction: ModelRequest): string[] {
  const [was, is] = [main.body, prediction.body].map((body) => body as RequestBody) as [RequestBody, RequestBody];
  const fields = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((name) => name !== 'messages' && !PREDICTION_ONLY.has(name));
  return [
    ...fields.filter((name) => JSON.stringify(was[name]) !== JSON.stringify(is[name])),
    ...was.messages.flatMap((message, index) => (JSON.stringify(message) === JSON.stringify(is.messages[index]) ? [] : [`messages[${String(index)}]`])),
  ];
}

export function expectPredictionsKeepThePrefix(model: FakeModel, order: readonly ('main' | 'compaction' | 'prediction')[]): void {
  const requests = model.requests();
  expect(requests.map((request) => request.lane), '每个结束的回合只预测一次，回合中途和被打断后都不多发').toEqual(order);
  let main: ModelRequest | undefined;
  for (const request of requests) {
    if (request.lane === 'main') main = request;
    if (request.lane !== 'prediction') continue;
    expect(changedParts(main!, request), `预测请求 #${String(request.index)} 的模型设置、工具和历史都接着主请求 #${String(main!.index)}，供应商才读得到缓存`).toEqual([]);
  }
}
