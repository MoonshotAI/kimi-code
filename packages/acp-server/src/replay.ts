/**
 * `session/load` history replay — projects the main agent's persisted context
 * history (`IAgentLoopService.history()`) into an ordered batch of ACP
 * `session/update` notifications so a loaded session re-renders its prior
 * turns on the client.
 *
 * Pure projection: {@link projectHistoryToSessionUpdates} maps a
 * `AcpHistoryMessage[]` to a `SessionNotification[]` with no IO, so the mapping
 * is unit-testable without a live connection. The caller (`AcpSession`)
 * awaits each push in order — replay is a one-shot batch whose completion
 * ordering is what tells `loadSession` the response is safe to return.
 *
 * Turn / tool-call correlation: agent-core-v2 persists tool calls on the
 * assistant message that issued them and tool results as separate `tool`-role
 * messages. ACP needs a single `toolCallId` to correlate the create with its
 * terminal update. Since the persisted history carries no real turn ids, the
 * replay mints a synthetic monotonically-increasing `turnId` per assistant
 * message and records `toolCallId → turnId` so the trailing `tool` messages
 * can look up the id that issued them.
 */

import type { ContentBlock, SessionNotification } from '@agentclientprotocol/sdk';
import { parseImageDataUrl, type ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
import { isUserPromptSubmitHookPart } from '@moonshot-ai/agent-core-v2/agent/contextMemory/hookParts';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';
import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';
import { stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';

import { type AcpImage, displayBlockToDiff, imageUrls, toolPartsToAcpContent, userTextToAcpContent } from './convert';
import {
  acpToolCallId,
  assistantDeltaToSessionUpdate,
  replayedToolTitle,
  thinkingDeltaToSessionUpdate,
  toolCallLocations,
  toolCallStartToSessionUpdate,
} from './events-map';
import { log } from './log';

export interface AcpHistoryOrigin {
  readonly kind: string;
  readonly phase?: 'input' | 'output';
  readonly trigger?: string;
  readonly skillName?: string;
  readonly skillArgs?: string;
  readonly skillSource?: string;
  readonly pluginId?: string;
  readonly commandName?: string;
  readonly commandArgs?: string;
}

export interface AcpHistoryMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: readonly ContentPart[];
  readonly toolCalls?: readonly ToolCall[];
  readonly toolCallId?: string;
  readonly id?: string;
  readonly origin?: AcpHistoryOrigin;
  readonly isError?: boolean;
  readonly toolCallDisplays?: Readonly<Record<string, ToolInputDisplay>>;
}

function isRealUserInput(message: AcpHistoryMessage): boolean {
  if (message.role !== 'user') return false;
  const origin = message.origin;
  if (origin === undefined) return true;
  if (origin.kind === 'user') return true;
  return (origin.kind === 'skill_activation' || origin.kind === 'plugin_command') && origin.trigger === 'user-slash';
}

const FILE_REFERENCE = /^(?:\/|[A-Za-z]:\/)[^\r\n]*$/;

export interface ReplayContext {
  readonly cwd?: string;
  readonly skillCommandMap?: ReadonlyMap<string, string>;
  readonly images?: ReplayImages;
  readonly callIdPrefix?: string;
  readonly runningTurnId?: number;
}

interface ReplayedCall {
  readonly toolCallId: string;
  readonly display: ToolInputDisplay | undefined;
  readonly title: string | undefined;
}

type ReplayImages = ReadonlyMap<AcpHistoryMessage, ReadonlyMap<string, AcpImage>>;

const MAX_REPLAYED_TOOL_IMAGE_CHARS = 64 * 1024 * 1024;

export async function readShownImages(
  messages: readonly AcpHistoryMessage[],
  mediaStore: ISessionMediaStore | undefined,
  maxToolImageChars = MAX_REPLAYED_TOOL_IMAGE_CHARS,
): Promise<ReplayImages> {
  const shown = new Map<AcpHistoryMessage, ReadonlyMap<string, AcpImage>>();
  const known = new Map<string, AcpImage>();
  let toolChars = 0;
  for (const message of messages.toReversed()) {
    const fromTool = message.role === 'tool';
    if (!fromTool && !(message.role === 'user' && isRealUserInput(message))) continue;
    if (fromTool && toolChars > maxToolImageChars) continue;
    const urls = imageUrls(message.content);
    if (urls.length === 0) continue;
    const images = await readImages(urls, mediaStore, known);
    if (fromTool) {
      for (const url of urls) toolChars += images.get(url)?.data.length ?? 0;
      if (toolChars > maxToolImageChars) continue;
    }
    for (const [url, image] of images) known.set(url, image);
    shown.set(message, images);
  }
  return shown;
}

export async function readImages(
  urls: readonly string[],
  mediaStore: ISessionMediaStore | undefined,
  known?: ReadonlyMap<string, AcpImage>,
): Promise<ReadonlyMap<string, AcpImage>> {
  const images = new Map<string, AcpImage>();
  for (const url of new Set(urls)) {
    const image = known?.get(url) ?? (await readImage(url, mediaStore));
    if (image !== undefined) images.set(url, image);
  }
  return images;
}

async function readImage(url: string, mediaStore: ISessionMediaStore | undefined): Promise<AcpImage | undefined> {
  const inline = parseImageDataUrl(url);
  if (inline !== null) return { mimeType: inline.mimeType, data: inline.base64 };
  try {
    const stored = await mediaStore?.get(url);
    if (stored === undefined) return undefined;
    return { mimeType: stored.mimeType, data: Buffer.from(stored.bytes).toString('base64') };
  } catch (error) {
    log.warn('acp: could not read an image of the conversation', {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

export function projectHistoryToSessionUpdates(
  sessionId: string,
  messages: readonly AcpHistoryMessage[],
  context: ReplayContext = {},
): SessionNotification[] {
  const out: SessionNotification[] = [];
  let turnId = 0;
  let userIndex = 0;
  const calls = new Map<string, ReplayedCall>();
  const answered = new Set(messages.flatMap((message) => message.role === 'tool' ? [message.toolCallId] : []));
  const skillCommandMap = context.skillCommandMap ?? new Map<string, string>();

  for (const message of messages) {
    switch (message.role) {
      case 'user': {
        userIndex += 1;
        const messageId =
          message.id !== undefined && message.id.length > 0 ? message.id : `replay_user_${userIndex}`;
        for (const content of userContent(message, skillCommandMap, context.images?.get(message))) {
          out.push({ sessionId, update: { sessionUpdate: 'user_message_chunk', messageId, content } });
        }
        break;
      }
      case 'assistant': {
        turnId += 1;
        let thinkIndex = 0;
        for (const part of message.content) {
          const update = assistantContentPartToUpdate(part, sessionId, turnId, message.id, thinkIndex);
          if (part.type === 'think') thinkIndex += 1;
          if (update !== null) out.push(update);
        }
        for (const toolCall of message.toolCalls ?? []) {
          const args = parseToolCallArguments(toolCall.arguments);
          const display = message.toolCallDisplays?.[toolCall.id] ?? editDisplay(toolCall.name, args, context.cwd);
          const title = replayedToolTitle(toolCall.name, args, context.cwd);
          const running = context.runningTurnId !== undefined && !answered.has(toolCall.id);
          const toolCallId = running
            ? acpToolCallId(context.runningTurnId, toolCall.id)
            : `${context.callIdPrefix ?? ''}${acpToolCallId(turnId, toolCall.id)}`;
          calls.set(toolCall.id, { toolCallId, display, title });
          out.push(syntheticToolCall(sessionId, turnId, toolCallId, toolCall, args, display, context.cwd));
          if (running || !answered.has(toolCall.id)) {
            out.push({
              sessionId,
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId,
                ...(title === undefined ? {} : { title }),
                status: running ? 'in_progress' : 'failed',
              },
            });
          }
        }
        break;
      }
      case 'tool': {
        const call = calls.get(message.toolCallId ?? '');
        if (call === undefined) break;
        out.push(toolMessageToUpdate(message, sessionId, call, context.images?.get(message)));
        break;
      }
      default:
        break;
    }
  }
  return out;
}

export function sentTexts(messages: readonly AcpHistoryMessage[], skillCommandMap: ReadonlyMap<string, string>): string[] {
  return messages.flatMap((message) => {
    if (message.role !== 'user') return [];
    const content = userContent(message, skillCommandMap, undefined);
    return content.length === 0 ? [] : [content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(' ')];
  });
}

function userContent(
  message: AcpHistoryMessage,
  skillCommandMap: ReadonlyMap<string, string>,
  images: ReadonlyMap<string, AcpImage> | undefined,
): ContentBlock[] {
  const command = commandTexts(message, skillCommandMap);
  const blocks: ContentBlock[] = (command ?? []).map((text) => ({ type: 'text', text }));
  if (!isRealUserInput(message)) return blocks;
  let textBefore: string | undefined;
  for (const part of stripBundledSkillBlocks(message)) {
    if (part.type !== 'text') {
      const image = part.type === 'image_url' ? images?.get(part.imageUrl.url) : undefined;
      if (image !== undefined) blocks.push({ type: 'image', ...image });
      textBefore = undefined;
    } else if (command === undefined && part.text && !isUserPromptSubmitHookPart(part)) {
      const block = userTextToAcpContent(part.text);
      const text = block.type === 'text' ? block.text : undefined;
      blocks.push(text !== undefined && startsNewLine(textBefore, text) ? { type: 'text', text: `\n${text}` } : block);
      textBefore = text;
    }
  }
  return blocks;
}

function startsNewLine(before: string | undefined, text: string): boolean {
  if (before === undefined || /\s$/.test(before) || /^\s/.test(text)) return false;
  return !FILE_REFERENCE.test(before) && !FILE_REFERENCE.test(text);
}

function commandTexts(
  message: AcpHistoryMessage,
  skillCommandMap: ReadonlyMap<string, string>,
): string[] | undefined {
  const origin = message.origin;
  if (origin?.kind === 'shell_command') return shellCommandTexts(message.content, origin.phase ?? 'input');
  if (origin?.kind !== 'skill_activation' && origin?.kind !== 'plugin_command') return undefined;
  if (!isRealUserInput(message)) return [];
  if (origin.kind === 'plugin_command') {
    return [slashCommandText(`${origin.pluginId ?? ''}:${origin.commandName ?? ''}`, origin.commandArgs)];
  }
  const skillName = origin.skillName ?? '';
  const sourceName = origin.skillSource === 'builtin' ? skillName : `skill:${skillName}`;
  const name = skillCommandName(skillCommandMap, skillName, sourceName);
  return [slashSkillText(message.content, slashCommandText(name, origin.skillArgs), [name, sourceName, skillName])];
}

function skillCommandName(
  skillCommandMap: ReadonlyMap<string, string>,
  skillName: string,
  sourceName: string,
): string {
  if (skillCommandMap.get(sourceName) === skillName) return sourceName;
  return [...skillCommandMap].find(([, target]) => target === skillName)?.[0] ?? sourceName;
}

function shellCommandTexts(content: readonly ContentPart[], phase: 'input' | 'output'): string[] {
  const text = content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
  if (phase === 'input') return [`$ ${(bashTag(text, 'bash-input') ?? text).trim()}\n\n`];
  const output = [bashTag(text, 'bash-stdout'), bashTag(text, 'bash-stderr')]
    .map((stream) => stream?.trimEnd() ?? '')
    .filter((stream) => stream.length > 0)
    .join('\n');
  if (output.length === 0) return [];
  const longestBackticks = Math.max(0, ...[...output.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(Math.max(3, longestBackticks + 1));
  return [`${fence}\n${output}\n${fence}\n\n`];
}

function bashTag(text: string, tag: 'bash-input' | 'bash-stdout' | 'bash-stderr'): string | undefined {
  const inner = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1];
  return inner
    ?.replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

function slashSkillText(content: readonly ContentPart[], command: string, names: readonly string[]): string {
  const parts = content.filter((part) => !isUserPromptSubmitHookPart(part));
  const callerParts = parts[0]?.type === 'text' ? parts.slice(1) : parts;
  const callerText = callerParts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
    .trim();
  if (callerText.length === 0) return command;
  const alreadyTyped = names.some((name) => callerText.split(/\s/, 1)[0] === `/${name}`);
  return alreadyTyped ? callerText : `${command} ${callerText}`;
}

function slashCommandText(name: string, args: string | undefined): string {
  const trimmed = args?.trim() ?? '';
  return trimmed.length > 0 ? `/${name} ${trimmed}` : `/${name}`;
}

function assistantContentPartToUpdate(
  part: ContentPart,
  sessionId: string,
  turnId: number,
  persistedId: string | undefined,
  thinkIndex: number,
): SessionNotification | null {
  const baseId = persistedId !== undefined && persistedId.length > 0 ? persistedId : `replay_msg_${turnId}`;
  if (part.type === 'text' && part.text) {
    return assistantDeltaToSessionUpdate(sessionId, {
      type: 'assistant.delta',
      turnId,
      delta: part.text,
    }, baseId);
  }
  if (part.type === 'think' && part.think && part.hidden !== true) {
    return thinkingDeltaToSessionUpdate(sessionId, {
      type: 'thinking.delta',
      turnId,
      delta: part.think,
    }, `${baseId}:thought:${thinkIndex}`);
  }
  return null;
}

function editDisplay(name: string, args: unknown, cwd: string | undefined): ToolInputDisplay | undefined {
  if (name !== 'Edit' || typeof args !== 'object' || args === null) return undefined;
  const { old_string: before, new_string: after } = args as Record<string, unknown>;
  const path = toolCallLocations(name, args, undefined, cwd)?.[0]?.path;
  if (path === undefined || typeof before !== 'string' || typeof after !== 'string') return undefined;
  return { kind: 'file_io', operation: 'edit', path, before, after };
}

function syntheticToolCall(
  sessionId: string,
  turnId: number,
  toolCallId: string,
  toolCall: ToolCall,
  args: unknown,
  display: ToolInputDisplay | undefined,
  cwd: string | undefined,
): SessionNotification {
  const notification = toolCallStartToSessionUpdate(sessionId, {
    type: 'tool.call.started',
    origin: 'loop',
    turnId,
    toolCallId: toolCall.id,
    name: toolCall.name,
    args,
    display,
  });
  if (notification.update.sessionUpdate !== 'tool_call') return notification;
  const locations = toolCallLocations(toolCall.name, args, display, cwd);
  return { ...notification, update: { ...notification.update, toolCallId, locations } };
}

function toolMessageToUpdate(
  message: AcpHistoryMessage,
  sessionId: string,
  { toolCallId, display, title }: ReplayedCall,
  images: ReadonlyMap<string, AcpImage> | undefined,
): SessionNotification {
  const isError = message.isError === true;
  const diff = isError ? undefined : displayBlockToDiff(display);
  const content = toolPartsToAcpContent(message.content, images);
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      ...(title === undefined ? {} : { title }),
      status: isError ? 'failed' : 'completed',
      content: diff === undefined ? content : [diff, ...content],
    },
  };
}

function parseToolCallArguments(rawArguments: string | null): unknown {
  if (rawArguments === null || rawArguments === '') return {};
  try {
    return JSON.parse(rawArguments);
  } catch {
    return rawArguments;
  }
}
