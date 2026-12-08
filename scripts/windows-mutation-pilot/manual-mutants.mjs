import { readFileSync, writeFileSync } from 'node:fs';

const MUTANTS = {
  'cron-sigusr1': {
    file: 'packages/agent-core-v2/src/features/cron/cronService.ts',
    from: "if (process.platform !== 'win32' && config.manualTick) {",
    to: 'if (config.manualTick) {',
  },
  'host-is-windows': {
    file: 'packages/agent-core-v2/src/os/backends/node-local/hostProcessService.ts',
    from: "const isWindows: boolean = process.platform === 'win32';",
    to: 'const isWindows: boolean = false;',
  },
  'rg-binary-name': {
    file: 'packages/agent-core-v2/src/os/backends/node-local/tools/rgLocator.ts',
    from: "return process.platform === 'win32' ? 'rg.exe' : 'rg';",
    to: "return 'rg';",
  },
  'rg-path-separator': {
    file: 'packages/agent-core-v2/src/os/backends/node-local/tools/rgLocator.ts',
    from: "const sep = process.platform === 'win32' ? ';' : ':';",
    to: "const sep = ':';",
  },
};

const [id] = process.argv.slice(2);
if (id === 'baseline') {
  const files = [...new Set(Object.values(MUTANTS).map(mutant => mutant.file))];
  process.stdout.write(`${files.join('\n')}\n`);
} else {
  const mutant = MUTANTS[id];
  if (mutant === undefined) throw new Error(`unknown mutant ${id}; known: baseline, ${Object.keys(MUTANTS).join(', ')}`);
  const source = readFileSync(mutant.file, 'utf8');
  const count = source.split(mutant.from).length - 1;
  if (count !== 1) throw new Error(`${mutant.file} must contain the original text exactly once, found ${count}: ${mutant.from}`);
  writeFileSync(mutant.file, source.replace(mutant.from, mutant.to));
  process.stderr.write(`${id}: ${mutant.file}\n- ${mutant.from}\n+ ${mutant.to}\n`);
  process.stdout.write(`${mutant.file}\n`);
}
