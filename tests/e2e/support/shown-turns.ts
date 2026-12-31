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

const squash = (text: string): string => text.replaceAll(/\s+/g, '');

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
