import { readFileSync, writeFileSync } from 'node:fs';

const MUTANTS = {
  'default-path-class': {
    file: 'packages/agent-core-v2/src/tool/path-access.ts',
    from: "const DEFAULT_PATH_CLASS: PathClass = process.platform === 'win32' ? 'win32' : 'posix';",
    to: "const DEFAULT_PATH_CLASS: PathClass = 'posix';",
  },
  'host-path-class': {
    file: 'packages/agent-core-v2/src/app/project/projectWorkDir.ts',
    from: "const HOST_PATH_CLASS: PathClass = process.platform === 'win32' ? 'win32' : 'posix';",
    to: "const HOST_PATH_CLASS: PathClass = 'posix';",
  },
  'watch-long-path': {
    file: 'packages/agent-core-v2/src/human/utils/watch.ts',
    from: "process.platform === 'win32' && /~\\d/.test(path) ? resolveLongPath(path) : path,",
    to: 'path,',
  },
  'watch-kimi-dir-case': {
    file: 'packages/agent-core-v2/src/human/utils/watch.ts',
    from: "return process.platform === 'win32' ? name.toLowerCase() === '.kimi-code' : name === '.kimi-code';",
    to: "return name === '.kimi-code';",
  },
  'watch-same-path-case': {
    file: 'packages/agent-core-v2/src/human/utils/watch.ts',
    from: "return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;",
    to: 'return a === b;',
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
