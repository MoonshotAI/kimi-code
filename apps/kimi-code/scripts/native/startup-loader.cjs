const { getRawAsset } = require('node:sea');
const { Script } = require('node:vm');

const importModule = (specifier, options) => import(specifier, options);

function load(name) {
  const script = new Script(Buffer.from(getRawAsset(`startup/${name}.cjs`)).toString('utf8'), {
    filename: `${name}.cjs`,
    cachedData: Buffer.from(getRawAsset(`startup/${name}.cache`)),
  });
  if (script.cachedDataRejected && process.env.KIMI_CODE_NATIVE_ASSET_SMOKE === '1') {
    throw new Error(`The embedded code cache of ${name} was rejected.`);
  }
  return script.runInThisContext();
}

function runMain() {
  load('main')(exports, require, module, __filename, __dirname, importModule);
}

if (process.argv.length === 2 && process.stdin.isTTY && process.stdout.isTTY) {
  const early = { exports: {} };
  load('early')(early.exports, require, early, __filename, __dirname, importModule);
  early.exports.shown.then(() => {
    setImmediate(runMain);
  });
} else {
  runMain();
}
