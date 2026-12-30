const { getRawAsset } = require('node:sea');
const { Script } = require('node:vm');

const importModule = (specifier, options) => import(specifier, options);

function read(name) {
  return Buffer.from(getRawAsset(`startup/${name}.cjs`)).toString('utf8');
}

function compile(name, source) {
  const script = new Script(source, {
    filename: `${name}.cjs`,
    cachedData: Buffer.from(getRawAsset(`startup/${name}.cache`)),
  });
  if (script.cachedDataRejected && process.env.KIMI_CODE_NATIVE_ASSET_SMOKE === '1') {
    throw new Error(`The embedded code cache of ${name} was rejected.`);
  }
  return script.runInThisContext();
}

function run(wrapper, target) {
  wrapper(target.exports, require, target, __filename, __dirname, importModule);
}

async function runAfterEarlyInput() {
  const early = { exports: {} };
  run(compile('early', read('early')), early);
  const { shown, drawWaitingKeys } = early.exports;
  await shown;
  await drawWaitingKeys();
  const source = read('main');
  await drawWaitingKeys();
  const main = compile('main', source);
  await drawWaitingKeys();
  run(main, module);
}

if (process.argv.length === 2 && process.stdin.isTTY && process.stdout.isTTY) {
  void runAfterEarlyInput();
} else {
  run(compile('main', read('main')), module);
}
