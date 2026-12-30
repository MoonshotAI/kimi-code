import type { FakeModel } from '#/model/fake-model';
import type { Lane } from '#/model/lanes';
import { say } from '#/model/steps';
import type { ReplyStep } from '#/model/types';

interface StructuredRequest {
  readonly response_format?: { readonly json_schema?: { readonly name?: string } };
}

export function predictionLane(model: FakeModel): Lane {
  return model.route('prediction', ({ body }) => (body as StructuredRequest).response_format?.json_schema?.name === 'next_prompt_prediction', 'side');
}

export function suggest(message: string): ReplyStep {
  return say(JSON.stringify({ show: 'yes', message }));
}
