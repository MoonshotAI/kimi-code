import nonStreamText from './non-stream-text';
import rateLimit from './rate-limit';
import streamOptionsMerge from './stream-options-merge';
import streamText from './stream-text';

export const openAITransportFixtures = [
  streamText,
  streamOptionsMerge,
  nonStreamText,
  rateLimit,
];
