import type { ViewMessage, ViewPart, ViewRole } from '#/model/types';

const REMINDER = /<system-reminder>([\s\S]*?)<\/system-reminder>/g;

export function withoutReminders(text: string): string {
  return text.replace(REMINDER, '').trim();
}

export function remindersIn(text: string): string[] {
  return [...text.matchAll(REMINDER)].map((match) => (match[1] ?? '').trim());
}

export function textOfParts(parts: readonly ViewPart[]): string {
  return parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

export function textsOf(messages: readonly ViewMessage[], role: ViewRole): string[] {
  return messages.filter((message) => message.role === role).map((message) => message.text);
}

export function firstUserText(messages: readonly ViewMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = withoutReminders(message.text);
    if (text !== '') return text;
  }
  return '';
}

export function userTextsSinceReply(messages: readonly ViewMessage[]): string[] {
  return userMessagesSinceReply(messages)
    .map((message) => withoutReminders(message.text))
    .filter((text) => text !== '');
}

export function remindersSinceReply(messages: readonly ViewMessage[]): string[] {
  return userMessagesSinceReply(messages).flatMap((message) => remindersIn(message.text));
}

export function historyFeatures(messages: readonly ViewMessage[]): string[] {
  const callNames = new Map<string, string>();
  const features = new Set<string>();
  for (const message of messages) {
    for (const call of message.calls) callNames.set(call.id, call.name);
    for (const feature of featuresOf(message, callNames)) features.add(feature);
  }
  return [...features].toSorted();
}

function featuresOf(message: ViewMessage, callNames: ReadonlyMap<string, string>): string[] {
  if (message.role === 'user') return partsOf(message).flatMap(userPartFeatures);
  if (message.role === 'assistant') return assistantFeatures(message);
  if (message.role === 'tool') return toolResultFeatures(message, callNames.get(message.callId ?? '') ?? 'an unknown tool');
  return [];
}

function partsOf(message: ViewMessage): readonly ViewPart[] {
  return message.parts.length > 0 || message.text === '' ? message.parts : [{ type: 'text', text: message.text }];
}

function userPartFeatures(part: ViewPart): string[] {
  if (part.type !== 'text') return [`user: ${part.type}`];
  const reminders = remindersIn(part.text).map((reminder) => `reminder: ${reminderKind(reminder)}`);
  return withoutReminders(part.text) === '' ? reminders : [...reminders, 'user: text'];
}

function reminderKind(reminder: string): string {
  const head = (reminder.split('\n')[0] ?? '').split(/\d/)[0] ?? '';
  return head.split(/\s+/).filter((word) => word !== '').slice(0, 5).join(' ').replace(/[^\p{L}\p{N}>_]+$/u, '');
}

function assistantFeatures(message: ViewMessage): string[] {
  return [
    ...((message.reasoning ?? '') === '' ? [] : ['assistant: thinking']),
    ...(withoutReminders(message.text) === '' ? [] : ['assistant: text']),
    ...message.calls.map((call) => `assistant: call ${call.name}`),
    ...(message.calls.length > 1 ? ['assistant: parallel calls'] : []),
  ];
}

function toolResultFeatures(message: ViewMessage, name: string): string[] {
  const parts = partsOf(message);
  const texts = parts.filter((part) => part.type === 'text');
  return [
    `tool result: ${name}`,
    ...(parts.some((part) => part.type === 'image' || part.type === 'video') ? [`tool result: ${name} with media`] : []),
    ...(texts.length > 1 ? [`tool result: ${name} in several text parts`] : []),
    ...(textOfParts(parts).trim() === '' ? [`tool result: ${name} without text`] : []),
  ];
}

function userMessagesSinceReply(messages: readonly ViewMessage[]): ViewMessage[] {
  const lastReply = messages.findLastIndex((message) => message.role === 'assistant');
  return messages.slice(lastReply + 1).filter((message) => message.role === 'user');
}
