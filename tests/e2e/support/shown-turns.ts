/** A prompt of the user and words of the answer that ended its turn. */
export interface ShownTurn {
  readonly prompt: string;
  readonly reply: string;
}

/** A message as a surface shows it, in the order it shows them. */
export interface ShownMessage {
  readonly from: 'user' | 'model';
  readonly text: string;
}

/** A message, or the line that sums up the tools used at this place in the conversation. */
export interface ShownEntry {
  readonly from: ShownMessage['from'] | 'tools' | 'task' | 'command' | 'agents';
  readonly text: string;
}

export interface ShownConversation {
  readonly entries: readonly ShownEntry[];
  /** False when the conversation goes on above what the surface shows. */
  readonly whole: boolean;
}

/** Whether the user or the model said a line, as opposed to a notice that a surface prints between their messages. */
export type Said = (line: string) => boolean;

const squash = (text: string): string => text.replaceAll(/\s+/g, '');

const lettersOf = (text: string): string => text.replaceAll(/[^\p{L}\p{N}]+/gu, '');

export function saidIn(texts: readonly string[]): Said {
  const said = texts.map(lettersOf).join('\n');
  return (line) => said.includes(lettersOf(line));
}

/** Adds up the summaries between two messages: a restart may split the same calls into other groups. */
function countedTools(summaries: readonly string[]): string {
  const counts = new Map<string, number>();
  const add = (kind: string, count: number): void => {
    counts.set(kind, (counts.get(kind) ?? 0) + count);
  };
  for (const summary of summaries) {
    const clauses = summary.split(/, | · /).map((text) => ({
      text,
      counted: /^(?:(read|ran|edited|made|searched|loaded|fetched|checked|used|called) )?([1-9]\d*) (files?|commands?|edits?|patterns?|pages?|tasks?|skills?|tools?|tool calls?|(?:web )?search(?:es)?|failed|interrupted)(?: \+(\d+))?(?: -(\d+))?(?: \(([1-9]\d*) failed\))?$/i.exec(text.trim()),
    }));
    // Only a counted summary can include plain actions such as “updated todos”.
    // A standalone card's entire label, including numbers and commas, identifies one call.
    if (!clauses.some(({ counted }) => counted) || clauses.some(({ counted, text }) => !counted && !/^[a-z]+(?: [a-z]+)*$/i.test(text))) {
      add(summary, 1);
      continue;
    }
    for (const { counted, text } of clauses) {
      if (!counted) {
        // The terminal capitalizes this action when it starts a new summary.
        add(text === 'updated todos' ? 'Updated todos' : text, 1);
        continue;
      }
      const [, verb = '', count, noun = '', added, removed, failed] = counted;
      const kind = `${verb} ${noun.replace(/(?<=ch)es$|s$/, '')}`.trim().toLowerCase();
      add(kind, Number(count));
      // The signed totals describe the whole group, independent of the last tool in it.
      if (added) add('lines added', Number(added));
      if (removed) add('lines removed', Number(removed));
      if (failed) add(`${kind} failed`, Number(failed));
    }
  }
  return [...counts].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([kind, count]) => `${kind}: ${count}`).join(', ');
}

interface Compared extends ShownEntry {
  /** The tools without the calls the user stopped: the product keeps no record of a call that the model had not finished writing. */
  readonly finished?: string;
}

// A count such as “Ran 2 commands · 1 interrupted” includes completed work.
const STOPPED_PREVIEW = /^(?:Edit|Write) .+ · (?:interrupted|stopped)$/i;

function comparable(entries: readonly ShownEntry[]): Compared[] {
  const compared: Compared[] = [];
  let summaries: string[] = [];
  const addTools = (): void => {
    const finished = summaries.filter((summary) => !STOPPED_PREVIEW.test(summary));
    if (summaries.length > 0) compared.push({ from: 'tools', text: countedTools(summaries), ...(finished.length < summaries.length ? { finished: countedTools(finished) } : {}) });
    summaries = [];
  };
  for (const entry of entries) {
    if (entry.from === 'tools') summaries.push(entry.text);
    else {
      addTools();
      compared.push(entry);
    }
  }
  addTools();
  return compared;
}

/** Says where a reopened conversation differs from what the user saw before closing it. Compares from the end: a surface may bring back only the latest turns. */
export function reopenedProblem(before: ShownConversation, after: ShownConversation): string | undefined {
  const names = { user: 'the prompt', model: 'the reply', tools: 'the tools', task: 'the background task', command: 'the command', agents: 'the agent group' };
  const describe = (entry: ShownEntry | undefined): string => (entry === undefined ? 'nothing' : `${names[entry.from]} ${JSON.stringify(entry.text)}`);
  const clipped = (short: string, long: string): boolean => short.length > 1 && short.endsWith('…') && long.startsWith(short.slice(0, -1));
  const seen = comparable(before.entries).toReversed();
  const back = comparable(after.entries).toReversed();
  if (seen.length === 0) return undefined;
  let at = 0;
  for (const was of seen) {
    const is = back[at];
    if (was.from === 'command' && is?.from === 'command' && (clipped(was.text, is.text) || clipped(is.text, was.text))) at += 1;
    else if (is?.from === was.from && [was.text, was.finished].some((text) => text !== undefined && squash(is.text) === squash(text))) at += 1;
    else if (was.finished === '' && is?.from !== 'tools') continue;
    else if (is === undefined && !after.whole && at > 0) return undefined;
    else return `the user saw ${describe(was)} before closing, and now ${describe(is)} is in its place, ${at + 1} from the end`;
  }
  return at === back.length || !before.whole ? undefined : `${describe(back[at])} was not there before the user closed the product`;
}

/** Says where the messages on a surface differ from the turns the conversation has: one is missing, new, changed or in another place. */
export function turnsProblem(messages: readonly ShownMessage[], expected: readonly ShownTurn[]): string | undefined {
  const turns: { readonly prompt: string; reply: string }[] = [];
  for (const { from, text } of messages) {
    if (from === 'user') turns.push({ prompt: text, reply: '' });
    else if (turns.length > 0) turns.at(-1)!.reply += `${text}\n`;
  }
  const matches = (turn: ShownTurn | undefined, wanted: ShownTurn): boolean =>
    turn !== undefined && squash(turn.prompt) === squash(wanted.prompt) && squash(turn.reply).split(squash(wanted.reply)).length === 2;
  const wrong = expected.findIndex((wanted, index) => !matches(turns[index], wanted));
  if (wrong < 0 && turns.length === expected.length) return undefined;
  const at = wrong < 0 ? expected.length : wrong;
  const describe = (turn: ShownTurn | undefined): string =>
    turn === undefined ? 'nothing' : `the prompt ${JSON.stringify(turn.prompt)} with an answer that ends in ${JSON.stringify(turn.reply.trim().split('\n').at(-1))}`;
  return `turn ${at + 1} should be ${describe(expected[at])}, but it is ${describe(turns[at])}; ${turns.length} turns are shown, and ${expected.length} should be`;
}

/** What a summary line says about tools: without the thinking, which has no time after a restart on some surfaces, and without how long the tools took. */
export function toolsUsed(summary: string): string {
  const read = /^(Read \d+ files?) · \d+ lines?$/.exec(summary);
  if (read?.[1]) return read[1];
  const parts = summary.trim().replace(/^(?:Thinking|Thought(?: for [^,·]+)?)\s*(?:[,·]\s*|$)/, '').split(' · ');
  const kept = parts.filter((part) => !/^\d[\d.]*(?:ms|s|m|h)(?: \d+(?:s|m))?$/.test(part.trim())).join(' · ');
  return kept.charAt(0).toUpperCase() + kept.slice(1);
}
