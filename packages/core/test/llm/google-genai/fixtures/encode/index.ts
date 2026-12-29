import gemini2ToolHistory from './gemini-2-tool-history';
import gemini3MinorVersionToolImage from './gemini-3-minor-version-tool-image';
import gemini3SignaturesAndMedia from './gemini-3-signatures-and-media';
import generationConfig from './generation-config';
import invalidToolArguments from './invalid-tool-arguments';
import jsonObject from './json-object';
import mediaLinksAndSystemText from './media-links-and-system-text';
import openaiPassthroughBlankPart from './openai-passthrough-blank-part';
import toolArgumentsNotAnObject from './tool-arguments-not-an-object';
import toolResultsThenUserReminders from './tool-results-then-user-reminders';
import toolResultsThenUserText from './tool-results-then-user-text';

export const googleGenAIEncodeFixtures = [
  generationConfig,
  gemini2ToolHistory,
  gemini3MinorVersionToolImage,
  gemini3SignaturesAndMedia,
  invalidToolArguments,
  jsonObject,
  mediaLinksAndSystemText,
  openaiPassthroughBlankPart,
  toolArgumentsNotAnObject,
  toolResultsThenUserReminders,
  toolResultsThenUserText,
];
