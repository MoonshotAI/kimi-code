export type HelloWorldRunSubcommand =
  | { readonly kind: 'status' }
  | { readonly kind: 'stage'; readonly arg: string }
  | { readonly kind: 'waive'; readonly arg: string };

/**
 * The run subcommands of `/hello-world`, in the web's spelling (`stage`,
 * `waive`) and in the TUI's own (`next`, `phase`, `skip`). Anything the
 * command does not recognise here is a task to start, so every subcommand
 * spelling has to be listed or it would be sent as a task instead.
 */
export function helloWorldRunSubcommand(input: string): HelloWorldRunSubcommand | undefined {
  const command = input.toLowerCase();
  if (command === 'status') return { kind: 'status' };
  if (command === 'next') return { kind: 'stage', arg: 'next' };
  const stage = /^(?:stage|phase)(?:\s+([\s\S]*))?$/i.exec(input);
  if (stage !== null) return { kind: 'stage', arg: stage[1]?.trim() ?? '' };
  const waive = /^(?:waive|skip)(?:\s+([\s\S]*))?$/i.exec(input);
  if (waive !== null) return { kind: 'waive', arg: waive[1]?.trim() ?? '' };
  return undefined;
}
