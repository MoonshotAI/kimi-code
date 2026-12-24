import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

import {
  Error2,
  ErrorCodes,
  parseDaemonFileUrl,
  type IAgentLoopService,
  type ISessionMediaStore,
  type PromptFileAttachment,
  type PromptSnapshot,
  type RestoredPrompt,
} from '@moonshot-ai/agent-core-v2';
import { BLOBREF_PROTOCOL } from '@moonshot-ai/agent-core-v2/agent/blob/agentBlobService';
import { isUserPromptSubmitHookPart } from '@moonshot-ai/agent-core-v2/agent/contextMemory/hookParts';
import { IMAGE_OMITTED_NOTICE_PREFIX } from '@moonshot-ai/agent-core-v2/agent/media/image-format-policy';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';

import type { PromptSkillActivation, PromptSubmission } from '../protocol/rest-prompt';
import { buildAttachedFileNotice } from './promptMedia';

type WirePart = PromptSubmission['content'][number];
type SentPart = Extract<WirePart, { readonly type: 'text' | 'image' | 'video' | 'file' }>;
type SentMedia = Extract<WirePart, { readonly type: 'image' | 'video' }>;

export interface AcceptedPrompt extends RestoredPrompt {
  readonly waiting?: PromptSnapshot;
}

export function acceptedPromptOf(loop: IAgentLoopService, promptId: string): AcceptedPrompt | undefined {
  const snapshot = loop.promptSnapshot(promptId);
  if (snapshot?.state !== 'pending') return loop.restoredPrompt(promptId);
  return { content: snapshot.message.content, origin: snapshot.message.origin, waiting: snapshot };
}

export function promptIdConflict(promptId: string): Error2 {
  return new Error2(ErrorCodes.PROMPT_ID_CONFLICT, `prompt_id '${promptId}' is already used by a different request`);
}

export async function isSamePrompt(
  accepted: AcceptedPrompt,
  sent: { readonly content: readonly WirePart[]; readonly skills: readonly PromptSkillActivation[] },
  media: ISessionMediaStore,
): Promise<boolean> {
  const { origin } = accepted;
  if (origin?.kind === 'skill_activation') return false;
  const skills = origin?.kind === 'user' ? origin.skillActivations ?? [] : [];
  if (skills.length !== sent.skills.length || !skills.every((skill, index) => isSameSkill(skill, sent.skills[index]!))) return false;
  const content = stripBundledSkillBlocks({ content: accepted.content, origin });
  return isSameContent(content, origin?.kind === 'user' ? origin.attachments : undefined, sent.content, media);
}

export async function isSameActivation(
  accepted: AcceptedPrompt,
  sent: { readonly skill: PromptSkillActivation; readonly attachments: readonly WirePart[] },
  media: ISessionMediaStore,
): Promise<boolean> {
  const { origin } = accepted;
  if (origin?.kind !== 'skill_activation' || !isSameSkill(origin, sent.skill)) return false;
  return isSameContent(accepted.content.slice(1), origin.attachments, sent.attachments, media);
}

function isSameSkill(
  accepted: { readonly skillName: string; readonly skillArgs?: string; readonly skillPath?: string },
  sent: PromptSkillActivation,
): boolean {
  return (
    accepted.skillName.toLowerCase() === sent.name.toLowerCase() &&
    (accepted.skillArgs ?? '') === (sent.args ?? '') &&
    (accepted.skillPath === undefined || sent.path === undefined || accepted.skillPath === sent.path)
  );
}

async function isSameContent(
  accepted: readonly ContentPart[],
  attachments: readonly PromptFileAttachment[] = [],
  sent: readonly WirePart[],
  media: ISessionMediaStore,
): Promise<boolean> {
  const kept = accepted.filter((part) => !isUserPromptSubmitHookPart(part) && !(part.type === 'text' && part.text.trim() === ''));
  const wanted = sent.filter((part): part is SentPart =>
    part.type === 'text' ? part.text.trim() !== '' : part.type === 'image' || part.type === 'video' || part.type === 'file');
  if (kept.length !== wanted.length) return false;
  for (const [index, part] of wanted.entries()) {
    if (!(await isSamePart(kept[index]!, attachments, part, media))) return false;
  }
  return true;
}

async function isSamePart(
  accepted: ContentPart,
  attachments: readonly PromptFileAttachment[],
  sent: SentPart,
  media: ISessionMediaStore,
): Promise<boolean> {
  if (sent.type === 'text') return accepted.type === 'text' && accepted.text.trim() === sent.text.trim();
  if (accepted.type === 'text') {
    const attachment = attachments.find(({ name, mediaType, size, path }) => accepted.text === buildAttachedFileNotice(name, mediaType, size, path));
    return attachment === undefined ? isOmittedImage(accepted.text, sent) : isAttachmentOf(attachment, sent);
  }
  if (sent.type === 'image' && accepted.type === 'image_url') return isSameMedia(accepted.imageUrl, sent, media);
  if (sent.type === 'video' && accepted.type === 'video_url') return isSameMedia(accepted.videoUrl, sent, media);
  return false;
}

function isAttachmentOf({ path }: PromptFileAttachment, sent: Exclude<SentPart, { readonly type: 'text' }>): boolean {
  const source = sent.type === 'file' ? sent : sent.source;
  if ('path' in source && source.path !== undefined) return path === source.path;
  const fileName = path.split(/[\\/]/).at(-1)!;
  if ('file_id' in source && source.file_id !== undefined) return fileName.startsWith(`${source.file_id}-`);
  if (!('data' in source)) return false;
  return fileName.startsWith(`${sha256(Buffer.from(source.data, 'base64')).slice(0, 32)}-`);
}

function isOmittedImage(notice: string, sent: SentPart): boolean {
  if (sent.type !== 'image' || !notice.startsWith(IMAGE_OMITTED_NOTICE_PREFIX)) return false;
  return sent.source.kind !== 'url' || sent.source.url.startsWith('data:') || notice.includes(sent.source.url);
}

async function isSameMedia(
  accepted: { readonly url: string; readonly name?: string },
  { source, name }: SentMedia,
  media: ISessionMediaStore,
): Promise<boolean> {
  const fileId = parseDaemonFileUrl(accepted.url)?.fileId;
  switch (source.kind) {
    case 'url':
      return mediaKey(accepted.url) === mediaKey(source.url);
    case 'file':
    case 'session_media':
      return fileId === source.file_id;
    case 'base64': {
      if (fileId === undefined) return mediaKey(accepted.url) === sha256(source.data);
      const kept = await media.read(fileId);
      return kept === undefined || Buffer.from(source.data, 'base64').equals(kept.data);
    }
    case 'path': {
      if (fileId === undefined || accepted.name !== (name ?? basename(source.path))) return false;
      const [kept, file] = await Promise.all([media.open(fileId), stat(source.path).catch(() => undefined)]);
      return kept === undefined || file === undefined || kept.size === file.size;
    }
  }
}

function mediaKey(url: string): string {
  const inline = /^data:[^;]+;base64,/.exec(url);
  if (inline !== null) return sha256(url.slice(inline[0].length));
  return url.startsWith(BLOBREF_PROTOCOL) ? url.slice(url.lastIndexOf(';') + 1) : url;
}

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
