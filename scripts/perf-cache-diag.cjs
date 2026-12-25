const { readFileSync, writeFileSync } = require('node:fs');
const { Script, constants } = require('node:vm');
const inspector = require('node:inspector');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

const [mode, dir, extra] = process.argv.slice(2);
const src = join(dir, 'main.cjs');
const cache = join(dir, 'main.cache');
const now = () => performance.now();
const options = (cachedData, filename = 'main.cjs') => ({ filename, cachedData, importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });

if (mode === 'load') {
  const bytes = readFileSync(extra === 'latin1' ? `${src}.latin1` : src);
  const cached = extra === 'none' ? undefined : readFileSync(extra === 'plain' ? `${cache}.plain` : cache);
  const a = now();
  const text = bytes.toString(extra === 'latin1' ? 'latin1' : 'utf8');
  const b = now();
  const script = new Script(text, options(cached));
  const c = now();
  script.runInThisContext();
  const d = now();
  if (script.cachedDataRejected) throw new Error('rejected');
  if (extra === 'none') writeFileSync(`${cache}.plain`, script.createCachedData());
  console.log(JSON.stringify([b - a, c - b, d - c]));
} else if (mode === 'loop') {
  const text = readFileSync(src, 'utf8');
  const cached = readFileSync(cache);
  for (let i = 0; i < 15; i++) {
    const s = new Script(text, options(cached, `m${i}.cjs`));
    if (s.cachedDataRejected) throw new Error('rejected');
  }
} else if (mode === 'summary') {
  const text = readFileSync(src, 'utf8');
  writeFileSync(`${src}.latin1`, Buffer.from(text.replace(/[^\x00-\xff]/g, '?'), 'latin1'));
  const median = (x) => x.sort((p, q) => p - q)[x.length >> 1].toFixed(1);
  for (const variant of ['none', 'recorded', 'plain', 'latin1']) {
    const rows = Array.from({ length: 11 }, () =>
      JSON.parse(execFileSync(process.execPath, ['--max-semi-space-size=16', __filename, 'load', dir, variant], { encoding: 'utf8' })));
    console.log(`RESULT ${variant}: decode ${median(rows.map((r) => r[0]))} compile ${median(rows.map((r) => r[1]))} run ${median(rows.map((r) => r[2]))}`);
  }
  for (const f of [src, cache, `${cache}.plain`]) console.log('RESULT size', f, readFileSync(f).length);
  let wide = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) wide++;
  console.log('RESULT chars', text.length, 'non-ASCII', wide);
} else if (mode === 'cover') {
  const session = new inspector.Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
  const { PassThrough } = require('node:stream');
  const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: () => input });
  Object.defineProperty(process, 'stdin', { value: input });
  Object.defineProperties(process.stdout, { isTTY: { value: true }, columns: { value: 120 }, rows: { value: 40 } });
  const text = readFileSync(src, 'utf8');
  const script = new Script(text, options());
  let screen = '';
  let typed = false;
  process.stdout.write = (chunk, encoding, callback) => {
    screen += String(chunk);
    if (!typed && screen.includes('startup-cache-model')) {
      typed = true;
      setImmediate(() => input.write('\x1b[200~diag-check\x1b[201~'));
    } else if (typed && screen.includes('diag-check')) {
      session.post('Profiler.takePreciseCoverage', (error, { result }) => {
        const functions = result.find((r) => r.url === 'main.cjs').functions.map((f) => [f.functionName, f.ranges[0].startOffset, f.ranges[0].endOffset, f.ranges[0].count]);
        writeFileSync(extra, JSON.stringify(functions));
        process.reallyExit(0);
      });
    }
    const done = typeof encoding === 'function' ? encoding : callback;
    if (done) process.nextTick(done);
    return true;
  };
  setTimeout(() => { process.stderr.write(screen); process.reallyExit(1); }, 60_000);
  process.argv = [process.execPath, process.execPath];
  script.runInThisContext()(exports, require, module, __filename, __dirname);
}
