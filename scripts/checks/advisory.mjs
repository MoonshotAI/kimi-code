export const ADVISORY_FLAG = '--advisory';

export function runAdvisory(name, args, main, write = (text) => process.stderr.write(text)) {
  if (!args.includes(ADVISORY_FLAG)) {
    return main(args);
  }
  const status = main(args.filter((arg) => arg !== ADVISORY_FLAG));
  if (status !== 1) {
    return status;
  }
  write(
    [
      `⚠ ${name}: reported but not enforced for now, so this run passes.`,
      '  Why: a pull request opened before this check existed can merge without having run it, and its findings would then fail lint on main for everyone.',
      '  What to do: if the findings above come from your change, fix them here. If they do not, leave them: the baseline on main is refreshed separately.',
      '',
    ].join('\n'),
  );
  return 0;
}
