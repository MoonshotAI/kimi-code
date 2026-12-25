import type { ChatTurn, ProjectMessageTurnData, ToolCall } from '../../../../src/renderer/core/client/types';
import type { AppProjectMessageReport } from '../../../../src/renderer/core/api';

export const TWELVE = ['node', 'tests', 'queue', 'w1', 'w2', 'w4', 'w6', 'w7', 'w9', 'w11', 'search', 'i1'];

export const TEXT = {
  utc: 'CI runs in UTC, so coupons end hours early there. The tests are right and the code is wrong. I’ll fix `coupon.ts` and leave the tests as they are.',
  gift: 'Gift cards have the same end date problem. Use the store’s time zone there too, and add a test for each.',
  mock: 'The mock is `test/mocks/payment.ts`. If a test needs other values, add a second mock next to it.',
  search: 'Library search now uses an index on title and author. A library of 10,000 papers takes 45 ms, down from 900 ms. The change is on `search-index`, ready to review.\n\nBuilding the index makes the first deploy about two minutes longer. Search keeps working on the old query until the index is ready.',
  friday: 'Node 24 lands on Friday. Rebase on `main` before you open a pull request.',
  forward: 'don’t change the payment mock, the iPad app uses it too.',
  brief: 'Find why the checkout suite fails on CI but passes locally. Fix the cause without loosening any assertion.',
};

const at = (time: string): string => new Date(`2026-12-24T${time}:00`).toISOString();

let serial = 0;
export function tool(name: string, arg: Record<string, unknown>, result?: Record<string, unknown>, overrides: Partial<ToolCall> = {}): ToolCall {
  serial += 1;
  return {
    id: `call_${serial}`,
    name,
    arg: JSON.stringify(arg),
    status: 'ok',
    ...(result === undefined ? {} : { resultText: JSON.stringify(result) }),
    ...overrides,
  };
}

let turnNo = 0;
export function user(text: string, overrides: Partial<ChatTurn> = {}): ChatTurn {
  turnNo += 1;
  return { id: `turn_${turnNo}`, role: 'user', no: turnNo, text, ...overrides };
}

export function assistant(parts: readonly (string | ToolCall)[], overrides: Partial<ChatTurn> = {}): ChatTurn {
  turnNo += 1;
  return {
    id: `turn_${turnNo}`,
    role: 'assistant',
    no: turnNo,
    text: parts.filter((part) => typeof part === 'string').join('\n\n'),
    tools: parts.filter((part) => typeof part !== 'string'),
    blocks: parts.map((part) => (typeof part === 'string' ? { kind: 'text', text: part } : { kind: 'tool', tool: part })),
    daemonTurnState: 'completed',
    ...overrides,
  };
}

export function incoming(messageId: string, text: string, message: Partial<ProjectMessageTurnData> = {}, time = '10:09'): ChatTurn {
  turnNo += 1;
  return {
    id: `turn_${turnNo}`,
    role: 'project_message',
    no: turnNo,
    text,
    createdAt: at(time),
    projectMessage: { messageId, fromAgentId: 'main', ...message },
  };
}

export function reported(messageId: string, threadId: string, title: string, text: string, report: Partial<AppProjectMessageReport> = {}, time = '10:31'): ChatTurn {
  return incoming(messageId, `Thread "${title}" (${threadId}) finished its turn (status: idle).\n\n${text}`, {
    fromAgentId: threadId,
    fromLabel: title,
    report: { status: 'idle', outcome: 'completed', ...report },
  }, time);
}

export function send(messageId: string, to: string | string[], content: string, time = '10:12'): ToolCall {
  return tool('SendMessage', { to, summary: 'Message', content }, { ok: true, message_id: messageId, to }, { startedAt: at(time) });
}

export function forward(messageId: string, to: string | string[], note?: string): ToolCall {
  return tool('ForwardMessage', { to, ...(note === undefined ? {} : { note }) }, { ok: true, forwarded: true, message_id: messageId, to, note: note ?? null }, { startedAt: at('10:38') });
}

const REPORTS: [string, string, string][] = [
  ['i1', 'Fix the title of shared links', 'Shared links now show the paper’s title and first author. Older links pick it up the next time someone opens them.'],
  ['i2', 'Stop duplicate reading reminders', 'Reminders were sent once per device. They now go out once per person, on the device used last.'],
  ['i3', 'Shorten the sign-in email', 'The email is down to three lines, and the link comes first.'],
  ['i4', 'Keep highlights after a re-upload', 'Highlights are matched by their text, so 97 of 100 in the test set stay in place. The other three are listed at the end of the paper.'],
  ['i5', 'Name the unused database indexes', 'Four indexes were not used in the last 30 days. Together they take 2.1 GB, and I haven’t removed any.'],
  ['i6', 'Sort search results by last opened', 'Results you opened recently come first. The old order is still there under Sort by title.'],
];

export function manyReports(): ChatTurn[] {
  return REPORTS.map(([id, title, text]) => reported(`s-${id}`, id, title, text, {}, '10:58'));
}

export function chatTurns(): ChatTurn[] {
  return [
    user('Checkout tests are failing on CI again, PDF import still blocks the web server, and I’d like us on Node 24 before Friday.'),
    assistant([
      'These touch different parts of the code, so they can run side by side. The Node upgrade merges last, so a red CI run is easy to trace.',
      tool('ThreadCreate', { title: 'Fix checkout tests', brief: TEXT.brief }, { thread_id: 'tests', title: 'Fix checkout tests' }),
      tool('ThreadCreate', { title: 'Upgrade to Node 24', brief: 'Move everything to Node 24.' }, { thread_id: 'node', title: 'Upgrade to Node 24' }),
      tool('ThreadCreate', { title: 'Move PDF import to a queue', brief: 'Take PDF parsing out of the request.' }, { thread_id: 'queue', title: 'Move PDF import to a queue' }),
    ]),
    incoming('m2', TEXT.utc, { fromAgentId: 'tests', fromLabel: 'Fix checkout tests' }, '10:09'),
    assistant([send('m4', 'tests', TEXT.gift)]),
    reported('r1', 'search', 'Faster library search', TEXT.search),
    assistant(['I’d release search on its own, before the Node upgrade, so the longer deploy doesn’t hide other problems.']),
    user(`@Fix checkout tests ${TEXT.forward}`),
    assistant([forward('f1', 'tests', TEXT.mock)]),
    user('Search can go out today. Tell everyone about Friday.'),
    assistant([send('g12', TWELVE, TEXT.friday, '10:52')]),
    ...manyReports(),
    assistant(['Six smaller fixes are ready to review. Start with the highlights, because three of a hundred no longer find their place.']),
  ];
}

export function threadTurns(): ChatTurn[] {
  return [
    incoming('b-tests', TEXT.brief, {}, '10:03'),
    assistant([
      'Four tests fail, all in `checkout/coupon.spec.ts`. They expect a coupon to end at midnight in the store’s time zone.',
      send('m2', 'coordinator', TEXT.utc, '10:09'),
    ]),
    incoming('m4', TEXT.gift, {}, '10:12'),
    assistant([
      tool('Edit', { path: 'checkout/gift-card.ts', old_string: 'a', new_string: 'b' }),
      tool('Bash', { command: 'pnpm test checkout' }),
      'Gift cards now end at midnight in the store’s time zone as well.',
    ]),
    incoming('f1', `@Fix checkout tests ${TEXT.forward}`, { forwarded: true, note: TEXT.mock }, '10:38'),
    assistant([
      'I’ll leave it alone. My tests pass with the mock as it is, so I don’t need a second one.\n\nI’m running the whole suite now, in case other code relied on UTC. While it runs, I’ll try both codes on the checkout page.',
    ], { daemonTurnState: 'in_progress' as never }),
  ];
}
