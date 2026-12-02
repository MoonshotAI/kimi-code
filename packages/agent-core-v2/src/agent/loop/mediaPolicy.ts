import { createMediaDegradeRecovery } from '@moonshot-ai/core/llm/builtin/policy/media-degrade';
import { isMediaPart, type Message, type ToolMessage, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { PolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import type { LlmErrorMessage } from '@moonshot-ai/core/llm/response';
import type { IConfigService } from '#/app/config/config';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { buildMediaPathTag, matchMediaPathTags, type MediaPathTag } from '#/agent/media/mediaRef';
import { mergedReadToolDefinition } from '#/agent/tools/os/read/mergedDefinition';
import { READ_MEDIA_FILE_TOOL_NAME } from '#/agent/tools/read-media-file/read-media-file';

const READ_TOOL_NAME = 'Read';

function mediaTagOf(message: ToolMessage): MediaPathTag | undefined {
  const text = message.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
  return matchMediaPathTags(text).find((entry) => entry.kind === 'image' || entry.kind === 'video');
}

function omittedReadMediaResult(toolName: string, tag: MediaPathTag): UserMessage {
  const hint =
    `[${tag.kind} omitted: a ${toolName} tool result was hidden because the current model does not support ${tag.kind} input; ` +
    `use a model with ${tag.kind} input capability to view it]`;
  return {
    role: 'user',
    content: [{ type: 'text', text: `${hint}\n${buildMediaPathTag(tag.kind, tag.path)}` }],
  };
}

function hideReadMediaResults(messages: readonly Message[]): readonly Message[] {
  const callNames = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls) {
      if (call.name === READ_MEDIA_FILE_TOOL_NAME || call.name === READ_TOOL_NAME) {
        callNames.set(call.id, call.name);
      }
    }
  }
  if (callNames.size === 0) return messages;
  const hiddenCallIds = new Set<string>();
  const mediaTags = new Map<string, MediaPathTag>();
  for (const [id, name] of callNames) {
    if (name === READ_MEDIA_FILE_TOOL_NAME) hiddenCallIds.add(id);
  }
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const toolName = callNames.get(message.toolCallId);
    if (toolName === undefined) continue;
    const tag = mediaTagOf(message);
    if (tag !== undefined && (toolName === READ_MEDIA_FILE_TOOL_NAME || message.content.some(isMediaPart))) {
      hiddenCallIds.add(message.toolCallId);
      mediaTags.set(message.toolCallId, tag);
    }
  }
  if (hiddenCallIds.size === 0) return messages;
  return messages.flatMap((message): Message | Message[] => {
    if (message.role === 'tool') {
      if (!hiddenCallIds.has(message.toolCallId)) return message;
      const tag = mediaTags.get(message.toolCallId);
      return tag === undefined ? [] : omittedReadMediaResult(callNames.get(message.toolCallId)!, tag);
    }
    if (message.role !== 'assistant') return message;
    const toolCalls = message.toolCalls.filter((call) => !hiddenCallIds.has(call.id));
    if (toolCalls.length === message.toolCalls.length) return message;
    if (toolCalls.length > 0 || message.content.length > 0) return { ...message, toolCalls };
    return [];
  });
}

export function registerAgentMediaTools(
  policy: PolicyRegistry,
  isMediaMerged: () => boolean = () => false,
  config?: IConfigService,
): () => void {
  return policy.addResolver({
    id: 'agent-media-tools',
    recoveryRequest: 'resolved',
    resolve: async (current) => {
      const merged = isMediaMerged();
      const capability = current.model.spec.capability;
      const supportsMedia = capability?.image_in === true || capability?.video_in === true;
      if (!merged && supportsMedia) {
        return current;
      }
      const tools = current.profile?.tools
        ?.filter((tool) => tool.name !== READ_MEDIA_FILE_TOOL_NAME)
        .map((tool) =>
          merged && supportsMedia && tool.name === READ_TOOL_NAME
            ? mergedReadToolDefinition(tool, config)
            : tool,
        );
      return {
        ...current,
        profile:
          current.profile === undefined
            ? undefined
            : {
                ...current.profile,
                tools,
              },
        content: supportsMedia
          ? current.content
          : { ...current.content, messages: hideReadMediaResults(current.content.messages) },
      };
    },
  });
}

const MEDIA_UPLOAD_FAILED = 'media-upload-failed';

function isUploadedMediaRequestError(error: LlmErrorMessage, rawError: unknown): boolean {
  if (error.kind !== 'status' || error.statusCode !== 400) return false;
  if (/failed to validate image_url content:\s*blob ID \S+ does not exist\b/i.test(error.message)) {
    return true;
  }
  if (error.message.trim() !== 'Invalid request Error') return false;
  if (typeof rawError !== 'object' || rawError === null) return false;
  const body = (rawError as { error?: unknown }).error;
  if (typeof body !== 'object' || body === null) return false;
  const { type, error: nested } = body as { type?: unknown; error?: { type?: unknown } };
  return (nested?.type ?? type) === 'invalid_request_error';
}

export function registerAgentMediaPolicy(
  policy: PolicyRegistry,
  service: IAgentMediaResolverService,
): () => void {
  const degradeRecovery = createMediaDegradeRecovery();
  const checkedUploadRuns = new WeakSet<AbortSignal>();
  const removeResolver = policy.addResolver({
    id: 'agent-media',
    resolve: async (current, control) => {
      const messages = await service.resolve(
        current.content.messages,
        current,
        control.signal,
      );
      return messages === current.content.messages
        ? current
        : { ...current, content: { ...current.content, messages } };
    },
  });
  const removeRecovery = policy.addRecovery({
    propose: async (ctx) => {
      const alreadyChecked = ctx.signal !== undefined && checkedUploadRuns.has(ctx.signal);
      if (
        !alreadyChecked &&
        !ctx.appliedRecoveries.some(({ strategy }) => strategy === MEDIA_UPLOAD_FAILED) &&
        ctx.resolvedRequest !== undefined &&
        isUploadedMediaRequestError(ctx.error, ctx.rawError)
      ) {
        if (ctx.signal !== undefined) checkedUploadRuns.add(ctx.signal);
        if (await service.recoverFailedUploads(ctx.resolvedRequest.content.messages, ctx.resolvedRequest, ctx.signal)) {
          return { strategy: MEDIA_UPLOAD_FAILED, action: 'retry' };
        }
      }
      return degradeRecovery.propose(ctx);
    },
  });
  return () => {
    removeResolver();
    removeRecovery();
  };
}
