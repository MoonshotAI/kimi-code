import multipleToolCalls from './multiple-tool-calls';
import passthrough from './passthrough';
import textAndReasoning, { configuredReasoningAlias } from './text-and-reasoning';
import toolArgumentsBeforeName from './tool-arguments-before-name';
import usageCacheMissing from './usage-cache-missing';
import usageCacheZero from './usage-cache-zero';
import usageChoice from './usage-choice';

export const openAIDecodeFixtures = [
  textAndReasoning,
  configuredReasoningAlias,
  toolArgumentsBeforeName,
  multipleToolCalls,
  passthrough,
  usageCacheMissing,
  usageCacheZero,
  usageChoice,
];
