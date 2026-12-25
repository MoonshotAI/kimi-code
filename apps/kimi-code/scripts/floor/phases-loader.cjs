const { appendFileSync } = require('node:fs');
const { getRawAsset } = require('node:sea');
const { Script, constants } = require('node:vm');

const marks = [['process start to our first line', performance.now()]];
const source = Buffer.from(getRawAsset('startup/main.cjs')).toString('utf8');
marks.push(['decode the source', performance.now()]);
const cachedData = Buffer.from(getRawAsset('startup/main.cache'));
marks.push(['take the code cache', performance.now()]);
const script = new Script(source, { filename: 'main.cjs', cachedData, importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
marks.push(['restore the compiled code', performance.now()]);
globalThis.__floorMark = (label) => { marks.push([label, performance.now()]); };
script.runInThisContext()(exports, require, module, __filename, __dirname);
marks.push(['run the entry module', performance.now()]);
setImmediate(() => marks.push(['first turn of the event loop after it', performance.now()]));
process.on('exit', () => {
  appendFileSync(process.env.PERF_PHASES ?? '/dev/null', `${JSON.stringify({ rejected: script.cachedDataRejected, marks })}\n`);
});
