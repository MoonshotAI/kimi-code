export type QuitBlockReason = 'busy' | 'remote-control';

export type QuitConfirmPurpose = 'quit' | 'restart' | 'update';

export interface QuitConfirmDetails {
  readonly purpose: QuitConfirmPurpose;
  readonly sessionTitles: readonly string[];
}

export interface UpdateRestartMessageCopy {
  readonly busy: string;
  readonly sessions: string;
  readonly moreSessions: (count: number) => string;
  readonly remoteControl: string;
}

export interface UpdateRestartContent {
  readonly intro?: string;
  readonly sessionTitles: readonly string[];
  readonly moreSessions?: string;
  readonly remoteControl?: string;
}

const SESSION_PREVIEW_LIMIT = 3;

export function asQuitConfirmDetails(value: unknown): QuitConfirmDetails {
  if (value === null || typeof value !== 'object') return { purpose: 'quit', sessionTitles: [] };
  const { purpose: rawPurpose, sessionTitles } = value as { purpose?: unknown; sessionTitles?: unknown };
  const purpose: QuitConfirmPurpose =
    rawPurpose === 'update' ? 'update' : rawPurpose === 'restart' ? 'restart' : 'quit';
  return {
    purpose,
    sessionTitles: Array.isArray(sessionTitles)
      ? sessionTitles.filter((title): title is string => typeof title === 'string')
      : [],
  };
}

export function updateRestartContent(
  copy: UpdateRestartMessageCopy,
  reasons: readonly QuitBlockReason[],
  sessionTitles: readonly string[],
): UpdateRestartContent {
  const remoteControl = reasons.includes('remote-control') ? copy.remoteControl : undefined;
  if (sessionTitles.length > 0) {
    const preview = sessionTitles.slice(0, SESSION_PREVIEW_LIMIT);
    const hidden = sessionTitles.length - SESSION_PREVIEW_LIMIT;
    return {
      intro: copy.sessions,
      sessionTitles: preview,
      moreSessions: hidden > 0 ? copy.moreSessions(hidden) : undefined,
      remoteControl,
    };
  }
  return {
    intro: reasons.includes('busy') ? copy.busy : undefined,
    sessionTitles: [],
    remoteControl,
  };
}

export function updateRestartMessage(
  copy: UpdateRestartMessageCopy,
  reasons: readonly QuitBlockReason[],
  sessionTitles: readonly string[],
): string {
  const content = updateRestartContent(copy, reasons, sessionTitles);
  const parts: string[] = [];
  if (content.sessionTitles.length > 0) {
    const preview = content.sessionTitles.map((title) => `• ${title}`);
    if (content.moreSessions !== undefined) preview.push(content.moreSessions);
    parts.push([content.intro, ...preview].filter((line): line is string => line !== undefined).join('\n'));
  } else if (content.intro !== undefined) {
    parts.push(content.intro);
  }
  if (content.remoteControl !== undefined) parts.push(content.remoteControl);
  return parts.join('\n\n');
}
