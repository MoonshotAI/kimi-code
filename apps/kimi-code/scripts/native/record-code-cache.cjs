const { readFileSync, writeFileSync } = require('node:fs');
const { PassThrough } = require('node:stream');
const { Script, constants } = require('node:vm');

const [sourcePath, cachePath, readyText] = process.argv.slice(2);
const TYPED_TEXT = 'startup-cache-check';

const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: () => input });
Object.defineProperty(process, 'stdin', { value: input });
Object.defineProperties(process.stdout, {
  isTTY: { value: true },
  columns: { value: 120 },
  rows: { value: 40 },
});

const script = new Script(readFileSync(sourcePath, 'latin1'), {
  filename: 'main.cjs',
  importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
});

let screen = '';
let typed = false;
process.stdout.write = (chunk, encoding, callback) => {
  screen += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (!typed && screen.includes(readyText)) {
    typed = true;
    setImmediate(() => input.write(`\x1b[200~${TYPED_TEXT}\x1b[201~`));
  } else if (typed && screen.includes(TYPED_TEXT)) {
    writeFileSync(cachePath, script.createCachedData());
    process.reallyExit(0);
  }
  const done = typeof encoding === 'function' ? encoding : callback;
  if (done) process.nextTick(done);
  return true;
};
setTimeout(() => {
  process.stderr.write(`The terminal did not become ready while recording the code cache:\n${screen}\n`);
  process.reallyExit(1);
}, 60_000);

process.argv = [process.execPath, process.execPath];
script.runInThisContext()(exports, require, module, __filename, __dirname);
