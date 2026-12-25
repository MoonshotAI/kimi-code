const { getRawAsset } = require('node:sea');
const { Script } = require('node:vm');

const importModule = (specifier, options) => import(specifier, options);

function load(name) {
  return new Script(Buffer.from(getRawAsset(`${name}.cjs`)).toString('utf8'), {
    filename: `${name.split('/')[1]}.cjs`,
    cachedData: Buffer.from(getRawAsset(`${name}.cache`)),
  }).runInThisContext();
}

if (process.argv.length === 2 && process.stdin.isTTY && process.stdout.isTTY) {
  load('startup/early')(exports, require, module, __filename, __dirname, importModule);
  setTimeout(() => load('startup/main')(exports, require, module, __filename, __dirname, importModule), 1);
} else {
  load('startup/main')(exports, require, module, __filename, __dirname, importModule);
}
