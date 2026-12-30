import { modelFactories } from '#/model/fake-model';
import { currentChecks } from '#/model/verification';

export const { createFakeModel, startFakeModel } = modelFactories(currentChecks);

export { FakeModelClosedError, FakeModelVerificationError, TestkitError, WaitTimeoutError } from '#/errors';
export { acceptanceProblems, type AcceptanceOptions } from '#/model/acceptance/check';
export type { ChatDialect } from '#/model/acceptance/shared';
export { callProblems, messageProblems } from '#/model/checks';
export type { ChunkingOptions } from '#/model/chunking';
export { requestCost, type RequestCost } from '#/model/cost';
export type { FakeModel, FakeModelOptions, RefusalOptions, RequestTarget } from '#/model/fake-model';
export type { Hold } from '#/model/holds';
export type { PlaybackSink } from '#/model/playback';
export type { IncomingRequest } from '#/model/transport';
export type { FileHandlers, FileReply, FileUpload, UploadFacts, UploadState } from '#/model/uploads';
export type { BuiltInLaneName, Lane, LaneMatcher, RoleOf } from '#/model/lanes';
export type { CacheBreakOptions, CacheBreakPart, PromptBoundary, PromptCacheBreak, PromptCacheEntry, PromptDifferenceOptions, PromptRegion } from '#/model/prompt-cache';
export { KIMI_MODELS, kimiModel, kimiModelOptions, type KimiModel, type KimiModelId } from '#/model/kimi-models';
export { predictionLane, suggest } from '#/model/prediction';
export {
  FAKE_PROVIDER_DEFAULTS,
  fakeModelConfig,
  PLAIN_MODEL,
  type FakeModelEndpoint,
  type FakeProviderOptions,
  type FakeProviderType,
} from '#/model/provider-config';
export type { RequestFacts } from '#/model/record';
export {
  after,
  batch,
  call,
  chatChunks,
  cutShort,
  disconnect,
  finishWith,
  held,
  httpError,
  interleave,
  networkError,
  paced,
  rawResponse,
  reply,
  say,
  saySigned,
  streamError,
  think,
  thinkRedacted,
  thinkSigned,
  unitsOf,
  withResponseId,
  withUsage,
  type CallOptions,
  type ChatChunksOptions,
  type DisconnectOptions,
  type HttpErrorOptions,
  type RawResponseOptions,
  type SayOptions,
} from '#/model/steps';
export {
  agent,
  askUserQuestion,
  bash,
  createGoal,
  edit,
  exitPlanMode,
  glob,
  grep,
  read,
  selectTools,
  skill,
  taskOutput,
  taskStop,
  todoList,
  updateGoal,
  write,
  writePlan,
  type AgentArgs,
  type AskUserQuestionArgs,
  type BashArgs,
  type CreateGoalArgs,
  type EditArgs,
  type GlobArgs,
  type GoalStatus,
  type GrepArgs,
  type Question,
  type QuestionOption,
  type ReadArgs,
  type SkillArgs,
  type TaskOutputArgs,
  type TaskStopArgs,
  type TodoItem,
  type WriteArgs,
} from '#/model/tools';
export type * from '#/model/types';
export { historyFeatures, remindersIn, withoutReminders } from '#/model/view';
