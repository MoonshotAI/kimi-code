import duplicateReasoningKeys from './duplicate-reasoning-keys';
import multipleToolCalls from './multiple-tool-calls';
import passthrough from './passthrough';
import textAndReasoning from './text-and-reasoning';
import toolArgumentsBeforeName from './tool-arguments-before-name';
import usageCacheMissing from './usage-cache-missing';
import usageCacheSplit from './usage-cache-split';
import usageCacheZero from './usage-cache-zero';
import usageChoice from './usage-choice';

export const openAIDecodeFixtures = [
  textAndReasoning,
  duplicateReasoningKeys,
  toolArgumentsBeforeName,
  multipleToolCalls,
  passthrough,
  usageCacheMissing,
  usageCacheZero,
  ...usageCacheSplit,
  usageChoice,
];
