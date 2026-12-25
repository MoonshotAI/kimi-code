const { getRawAsset } = require('node:sea');
const { Script, constants } = require('node:vm');

const { emitWarning } = process;
process.emitWarning = (warning, ...rest) => {
  if (!String(warning).startsWith('vm.USE_MAIN_CONTEXT_DEFAULT_LOADER ')) emitWarning.call(process, warning, ...rest);
};

function load(name) {
  return new Script(Buffer.from(getRawAsset(`${name}.cjs`)).toString('utf8'), {
    filename: `${name.split('/')[1]}.cjs`,
    cachedData: Buffer.from(getRawAsset(`${name}.cache`)),
    importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  }).runInThisContext();
}

if (process.argv.length === 2 && process.stdin.isTTY && process.stdout.isTTY) {
  load('startup/early')(exports, require, module, __filename, __dirname);
  setTimeout(() => load('startup/main')(exports, require, module, __filename, __dirname), 1);
} else {
  load('startup/main')(exports, require, module, __filename, __dirname);
}
