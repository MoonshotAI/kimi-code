import gemini2ToolHistory from './gemini-2-tool-history';
import gemini3SignaturesAndMedia from './gemini-3-signatures-and-media';
import generationConfig from './generation-config';
import invalidToolArguments from './invalid-tool-arguments';
import jsonObject from './json-object';
import openaiPassthroughBlankPart from './openai-passthrough-blank-part';
import toolResultsThenUserReminders from './tool-results-then-user-reminders';
import toolResultsThenUserText from './tool-results-then-user-text';

export const googleGenAIEncodeFixtures = [
  generationConfig,
  gemini2ToolHistory,
  gemini3SignaturesAndMedia,
  invalidToolArguments,
  jsonObject,
  openaiPassthroughBlankPart,
  toolResultsThenUserReminders,
  toolResultsThenUserText,
];
