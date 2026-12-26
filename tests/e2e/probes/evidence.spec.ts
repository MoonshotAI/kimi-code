import { expect, test } from '@playwright/test';

import { repliesOf } from '../surfaces/acp';
import { acrossPages, replyCount, screenOf, showsTool, transcriptCount, withoutScrollbar } from '../surfaces/tui';

test('ACP joins streamed text only within an assistant message', () => {
  const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }) as const;
  expect(repliesOf([
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } },
    chunk('Read '), chunk('2 files'),
    { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read 2 files' },
    chunk('after the tool'),
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hidden' } },
    chunk('after the thought'),
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'again' } },
    chunk('after the user'),
  ])).toEqual(['Read 2 files', 'after the tool', 'after the thought', 'after the user']);
});

test('terminal replies exclude old turns, prompts and tool cards, and count repeated answers', () => {
  const rows = [
    ' ❯ first', ' ● earlier', ' ❯ echo', ' ● before', ' ● Used Read (notes.txt)',
    '   tool content', ' ● after', ' ● Read 2 files before you deploy.', ' ● after',
  ];
  const screen = screenOf(rows, rows);
  expect(replyCount(screen, 'earlier')).toBe(0);
  expect(transcriptCount(screen, 'earlier')).toBe(1);
  expect(replyCount(screen, 'echo')).toBe(0);
  expect(transcriptCount(screen, 'echo')).toBe(1);
  expect(transcriptCount(screen, 'tool content')).toBe(0);
  expect(replyCount(screen, 'before after')).toBe(0);
  expect(replyCount(screen, 'Read 2 files')).toBe(1);
  expect(replyCount(screen, 'after')).toBe(2);
});

test('terminal scrollback counts the overlap once and keeps equal lines outside it', () => {
  const top = ['', ' ❯ first', ' ● marker', '   界界│', '   overlap', '↓ Jump to bottom'].map(row => withoutScrollbar(row, 8));
  const bottom = ['', '   界界', '   overlap', '   tail', ' ❯ again', ' ● marker'];
  const transcript = acrossPages([screenOf(top, top), screenOf(bottom, bottom)]);
  expect(transcript).toEqual(['', ' ❯ first', ' ● marker', '   界界', '   overlap', '   tail', ' ❯ again', ' ● marker']);
  const screen = screenOf(transcript, bottom);
  expect(transcriptCount(screen, '界界 overlap tail')).toBe(1);
  expect(transcriptCount(screen, 'marker')).toBe(2);
  expect(replyCount(screen, 'marker')).toBe(1);
  expect(withoutScrollbar('界│', 8)).toBe('界│');
});

test('a command must have printed the requested line, even above the viewport', () => {
  const top = ['', ' ❯ print', ' ● Ran a command · $ printf rea%s dy', '   ready', ' ● result', '↓ Jump to bottom'];
  const bottom = ['', ' ● result', '   more', '   text'];
  const turn = screenOf(acrossPages([screenOf(top, top), screenOf(bottom, bottom)]), bottom);
  const command = { name: 'Bash', target: 'printf rea%s dy', status: 'done' } as const;
  expect(showsTool(turn, { ...command, output: 'ready' }, [])).toBe(true);
  expect(showsTool(turn, { ...command, output: 'printf' }, [])).toBe(false);
  expect(showsTool(turn, { ...command, output: 'text' }, [])).toBe(false);
});
