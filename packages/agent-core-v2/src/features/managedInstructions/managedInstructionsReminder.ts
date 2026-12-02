import type { Message } from '@moonshot-ai/core/llm/message';

import { systemReminderContent } from '#/features/reminder/systemReminder';

const REMINDER_LEAD = 'The organization-managed policy instructions ';

export function pendingManagedInstructionsReminder(
  current: string,
  recorded: string,
  messages: readonly Message[],
): string | undefined {
  const reminder = managedInstructionsChangeText(current);
  const latest = latestManagedInstructionsReminder(messages);
  const delivered = latest === undefined ? recorded === current : latest === reminder.trim();
  return delivered ? undefined : reminder;
}

function latestManagedInstructionsReminder(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'user') continue;
    const content = systemReminderContent(message);
    if (content?.startsWith(REMINDER_LEAD) === true) return content;
  }
  return undefined;
}

function managedInstructionsChangeText(instructions: string): string {
  if (instructions.length === 0) {
    return `${REMINDER_LEAD}were withdrawn. Disregard any earlier organization-managed policy instructions, including those in your system prompt.`;
  }
  return `${REMINDER_LEAD}changed. The instructions below are now in effect and replace any earlier organization-managed policy instructions, including those in your system prompt.\n\n${instructions}`;
}
