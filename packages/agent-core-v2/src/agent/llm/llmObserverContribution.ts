import { collection } from '#/_base/di/collection';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import type { LlmRunObserver } from '@moonshot-ai/core/llm/policy/observer';

export const LlmObserverContribution = collection<ServiceIdentifier<LlmRunObserver>>('llm-run-observer');
