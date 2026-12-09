# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 13.52s | 1176 | 1.0ms | 175 |

**Top 10:** `bytes` 22.5%, `normalizeWindowsPath` 13.0%, `file` 9.1%, `stat` 8.5%, `mkdir` 5.3%, `normalizeString` 4.8%, `join` 4.3%, `parse` 4.2%, `normalize` 2.8%, `(anonymous)` 2.2%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 22.5% | 3.04s | 22.5% | 3.04s | `bytes` | `[native code]` |
| 13.0% | 1.75s | 15.3% | 2.07s | `normalizeWindowsPath` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 9.1% | 1.24s | 9.1% | 1.24s | `file` | `[native code]` |
| 8.5% | 1.15s | 8.5% | 1.15s | `stat` | `[native code]` |
| 5.3% | 720.9ms | 5.3% | 720.9ms | `mkdir` | `[native code]` |
| 4.8% | 653.9ms | 4.8% | 653.9ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:146` |
| 4.3% | 586.9ms | 4.3% | 586.9ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:63` |
| 4.2% | 574.0ms | 4.2% | 574.0ms | `parse` | `[native code]` |
| 2.8% | 382.9ms | 2.8% | 386.8ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:45` |
| 2.2% | 305.8ms | 2.2% | 305.8ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 1.8% | 247.0ms | 1.8% | 247.0ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:144` |
| 1.6% | 222.9ms | 1.7% | 230.9ms | `isAbsolute` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:161` |
| 1.5% | 211.0ms | 1.5% | 211.0ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:32` |
| 1.5% | 203.2ms | 6.8% | 924.1ms | `async mkdir` | `node:fs/promises:247` |
| 1.1% | 159.2ms | 1.1% | 159.2ms | `stringify` | `[native code]` |
| 1.1% | 157.9ms | 1.1% | 157.9ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:875` |
| 1.0% | 139.2ms | 1.0% | 139.2ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:64` |
| 0.9% | 128.8ms | 2.4% | 336.1ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:262` |
| 0.9% | 122.2ms | 0.9% | 122.2ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.8% | 108.7ms | 0.8% | 108.7ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:251` |
| 0.7% | 106.5ms | 0.7% | 106.5ms | `join` | `[native code]` |
| 0.7% | 101.8ms | 0.9% | 128.5ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:43` |
| 0.7% | 98.0ms | 0.7% | 98.0ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 0.7% | 96.6ms | 0.7% | 96.6ms | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` |
| 0.6% | 88.2ms | 35.3% | 4.77s | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:34` |
| 0.6% | 87.2ms | 68.4% | 9.25s | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:52` |
| 0.4% | 61.9ms | 35.8% | 4.84s | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:286` |
| 0.4% | 59.7ms | 0.4% | 59.7ms | `filter` | `[native code]` |
| 0.3% | 51.8ms | 0.3% | 51.8ms | `asyncFunctionDrive` | `[native code]` |
| 0.3% | 47.6ms | 0.3% | 47.6ms | `copyDataProperties` | `[native code]` |
| 0.3% | 45.8ms | 0.3% | 45.8ms | `FileStorageService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` |
| 0.3% | 42.9ms | 0.3% | 42.9ms | `decode` | `[native code]` |
| 0.3% | 41.8ms | 67.7% | 9.16s | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:51` |
| 0.3% | 40.7ms | 69.1% | 9.35s | `async readMeta` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:296` |
| 0.2% | 39.9ms | 0.2% | 39.9ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:28` |
| 0.2% | 38.3ms | 0.2% | 38.3ms | `writeFile` | `[native code]` |
| 0.2% | 35.3ms | 0.6% | 83.8ms | `anonymous` | `[native code]` |
| 0.2% | 31.7ms | 31.9% | 4.31s | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:38` |
| 0.2% | 27.3ms | 0.4% | 65.7ms | `async writeFile` | `node:fs/promises:190` |
| 0.1% | 26.7ms | 0.1% | 26.7ms | `cloneObject` | `[native code]` |
| 0.1% | 24.5ms | 0.1% | 24.5ms | `toSorted` | `[native code]` |
| 0.1% | 22.6ms | 0.1% | 22.6ms | `async writeFile` | `node:fs/promises:191` |
| 0.1% | 19.8ms | 68.6% | 9.28s | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:64` |
| 0.1% | 14.0ms | 0.1% | 14.0ms | `recoverCwd` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.0% | 11.9ms | 1.4% | 189.9ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:33` |
| 0.0% | 11.7ms | 0.0% | 11.7ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:47` |
| 0.0% | 11.1ms | 0.4% | 58.8ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:45` |
| 0.0% | 10.7ms | 0.0% | 10.7ms | `/^[A-Za-z]:\//` | `[native code]` |
| 0.0% | 10.0ms | 36.2% | 4.89s | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:892` |
| 0.0% | 9.6ms | 0.1% | 19.2ms | `(unknown)` | `[native code]` |
| 0.0% | 9.1ms | 0.1% | 17.3ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:899` |
| 0.0% | 8.1ms | 0.0% | 8.1ms | `push` | `[native code]` |
| 0.0% | 8.0ms | 0.0% | 8.0ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:42` |
| 0.0% | 7.9ms | 0.0% | 7.9ms | `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/` | `[native code]` |
| 0.0% | 7.5ms | 0.0% | 7.5ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` |
| 0.0% | 4.6ms | 0.0% | 4.6ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:42` |
| 0.0% | 3.9ms | 0.0% | 3.9ms | `/^[A-Za-z]:$/` | `[native code]` |
| 0.0% | 3.6ms | 0.0% | 3.6ms | `async mkdir` | `node:fs/promises:248` |
| 0.0% | 3.5ms | 0.0% | 3.5ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:58` |
| 0.0% | 3.1ms | 0.0% | 3.1ms | `async wrapped` | `node:fs/promises:248` |
| 0.0% | 3.0ms | 0.0% | 3.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\config\tomlWriteback.ts:212` |
| 0.0% | 2.0ms | 0.0% | 2.0ms | `hasOwnProperty` | `[native code]` |
| 0.0% | 2.0ms | 0.0% | 2.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `async list` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` |
| 0.0% | 1.6ms | 0.0% | 1.6ms | `node:crypto` | `node:crypto:83` |
| 0.0% | 1.6ms | 0.0% | 1.6ms | `_applyTransaction` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:69` |
| 0.0% | 1.4ms | 0.0% | 1.4ms | `get sessionsScope` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:7` |
| 0.0% | 1.1ms | 0.3% | 52.1ms | `require` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `Sandbox` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 974us | 0.0% | 974us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.0% | 908us | 0.0% | 908us | `getStreamOptions` | `internal:fs/streams` |
| 0.0% | 865us | 0.0% | 865us | `get length` | `[native code]` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 69.1% | 9.35s | 0.3% | 40.7ms | `async readMeta` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:296` |
| 69.1% | 9.35s | 0.0% | 0us | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:252` |
| 68.8% | 9.30s | 0.0% | 0us | `async readMeta` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:294` |
| 68.6% | 9.28s | 0.1% | 19.8ms | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:64` |
| 68.4% | 9.25s | 0.6% | 87.2ms | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:52` |
| 67.7% | 9.16s | 0.3% | 41.8ms | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:51` |
| 36.2% | 4.89s | 0.0% | 10.0ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:892` |
| 35.8% | 4.84s | 0.4% | 61.9ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:286` |
| 35.3% | 4.77s | 0.6% | 88.2ms | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:34` |
| 31.9% | 4.31s | 0.2% | 31.7ms | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:38` |
| 22.5% | 3.04s | 22.5% | 3.04s | `bytes` | `[native code]` |
| 15.3% | 2.07s | 0.0% | 0us | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:31` |
| 15.3% | 2.07s | 13.0% | 1.75s | `normalizeWindowsPath` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 9.1% | 1.24s | 9.1% | 1.24s | `file` | `[native code]` |
| 8.5% | 1.15s | 0.0% | 0us | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:46` |
| 8.5% | 1.15s | 8.5% | 1.15s | `stat` | `[native code]` |
| 7.7% | 1.04s | 0.0% | 0us | `async wrapped` | `node:fs/promises:247` |
| 6.8% | 927.8ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:49` |
| 6.8% | 924.1ms | 1.5% | 203.2ms | `async mkdir` | `node:fs/promises:247` |
| 6.6% | 901.0ms | 0.0% | 0us | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:35` |
| 5.3% | 720.9ms | 5.3% | 720.9ms | `mkdir` | `[native code]` |
| 4.8% | 653.9ms | 4.8% | 653.9ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:146` |
| 4.5% | 617.0ms | 0.0% | 0us | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:55` |
| 4.3% | 586.9ms | 4.3% | 586.9ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:63` |
| 4.2% | 574.0ms | 4.2% | 574.0ms | `parse` | `[native code]` |
| 2.8% | 386.8ms | 2.8% | 382.9ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:45` |
| 2.4% | 336.1ms | 0.9% | 128.8ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:262` |
| 2.2% | 305.8ms | 2.2% | 305.8ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 1.8% | 247.0ms | 1.8% | 247.0ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:144` |
| 1.7% | 230.9ms | 1.6% | 222.9ms | `isAbsolute` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:161` |
| 1.5% | 211.0ms | 1.5% | 211.0ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:32` |
| 1.4% | 189.9ms | 0.0% | 11.9ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:33` |
| 1.1% | 159.2ms | 1.1% | 159.2ms | `stringify` | `[native code]` |
| 1.1% | 159.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:52` |
| 1.1% | 157.9ms | 1.1% | 157.9ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:875` |
| 1.0% | 139.2ms | 1.0% | 139.2ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:64` |
| 0.9% | 128.5ms | 0.7% | 101.8ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:43` |
| 0.9% | 122.2ms | 0.9% | 122.2ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.8% | 108.7ms | 0.8% | 108.7ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:251` |
| 0.7% | 106.5ms | 0.7% | 106.5ms | `join` | `[native code]` |
| 0.7% | 105.3ms | 0.0% | 0us | `async stat` | `node:fs/promises:247` |
| 0.7% | 98.0ms | 0.7% | 98.0ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 0.7% | 96.6ms | 0.7% | 96.6ms | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` |
| 0.6% | 88.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:50` |
| 0.6% | 83.8ms | 0.2% | 35.3ms | `anonymous` | `[native code]` |
| 0.5% | 73.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:48` |
| 0.4% | 65.7ms | 0.2% | 27.3ms | `async writeFile` | `node:fs/promises:190` |
| 0.4% | 59.7ms | 0.4% | 59.7ms | `filter` | `[native code]` |
| 0.4% | 58.9ms | 0.0% | 0us | `__require2` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` |
| 0.4% | 58.8ms | 0.0% | 11.1ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:45` |
| 0.4% | 58.7ms | 0.0% | 0us | `async listLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:750` |
| 0.3% | 53.0ms | 0.0% | 0us | `bound require` | `[native code]` |
| 0.3% | 52.9ms | 0.0% | 0us | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:54` |
| 0.3% | 52.1ms | 0.0% | 1.1ms | `require` | `[native code]` |
| 0.3% | 51.8ms | 0.3% | 51.8ms | `asyncFunctionDrive` | `[native code]` |
| 0.3% | 47.6ms | 0.3% | 47.6ms | `copyDataProperties` | `[native code]` |
| 0.3% | 45.8ms | 0.3% | 45.8ms | `FileStorageService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` |
| 0.3% | 45.8ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:69` |
| 0.3% | 42.9ms | 0.0% | 0us | `decode` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:27` |
| 0.3% | 42.9ms | 0.3% | 42.9ms | `decode` | `[native code]` |
| 0.2% | 39.9ms | 0.2% | 39.9ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:28` |
| 0.2% | 38.3ms | 0.0% | 0us | `bound writeFile` | `[native code]` |
| 0.2% | 38.3ms | 0.2% | 38.3ms | `writeFile` | `[native code]` |
| 0.2% | 33.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:51` |
| 0.1% | 26.7ms | 0.1% | 26.7ms | `cloneObject` | `[native code]` |
| 0.1% | 24.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` |
| 0.1% | 24.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` |
| 0.1% | 24.5ms | 0.0% | 0us | `async listLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:755` |
| 0.1% | 24.5ms | 0.1% | 24.5ms | `toSorted` | `[native code]` |
| 0.1% | 22.6ms | 0.1% | 22.6ms | `async writeFile` | `node:fs/promises:191` |
| 0.1% | 19.2ms | 0.0% | 9.6ms | `(unknown)` | `[native code]` |
| 0.1% | 17.3ms | 0.0% | 9.1ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:899` |
| 0.1% | 14.0ms | 0.0% | 0us | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:259` |
| 0.1% | 14.0ms | 0.1% | 14.0ms | `recoverCwd` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.0% | 11.7ms | 0.0% | 11.7ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:47` |
| 0.0% | 10.8ms | 0.0% | 0us | `bound join` | `[native code]` |
| 0.0% | 10.7ms | 0.0% | 10.7ms | `/^[A-Za-z]:\//` | `[native code]` |
| 0.0% | 8.1ms | 0.0% | 8.1ms | `push` | `[native code]` |
| 0.0% | 8.0ms | 0.0% | 8.0ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:42` |
| 0.0% | 7.9ms | 0.0% | 7.9ms | `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/` | `[native code]` |
| 0.0% | 7.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:24` |
| 0.0% | 7.5ms | 0.0% | 7.5ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` |
| 0.0% | 7.0ms | 0.0% | 0us | `lib/sinon-esm.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` |
| 0.0% | 7.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` |
| 0.0% | 5.9ms | 0.0% | 0us | `lib/sinon.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` |
| 0.0% | 5.1ms | 0.0% | 0us | `node:fs/promises` | `node:fs/promises:2` |
| 0.0% | 5.1ms | 0.0% | 0us | `node:events` | `node:events:10` |
| 0.0% | 4.9ms | 0.0% | 0us | `lib/sinon/create-sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` |
| 0.0% | 4.9ms | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` |
| 0.0% | 4.6ms | 0.0% | 4.6ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:42` |
| 0.0% | 4.3ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 0.0% | 4.3ms | 0.0% | 0us | `internal:streams/readable` | `internal:streams/readable:2` |
| 0.0% | 4.3ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:2` |
| 0.0% | 4.3ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 0.0% | 4.3ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 0.0% | 3.9ms | 0.0% | 3.9ms | `/^[A-Za-z]:$/` | `[native code]` |
| 0.0% | 3.6ms | 0.0% | 3.6ms | `async mkdir` | `node:fs/promises:248` |
| 0.0% | 3.5ms | 0.0% | 3.5ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:58` |
| 0.0% | 3.1ms | 0.0% | 3.1ms | `async wrapped` | `node:fs/promises:248` |
| 0.0% | 3.0ms | 0.0% | 3.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\config\tomlWriteback.ts:212` |
| 0.0% | 2.0ms | 0.0% | 0us | `getBaseIntrinsic2` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2900` |
| 0.0% | 2.0ms | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11109` |
| 0.0% | 2.0ms | 0.0% | 0us | `bound call` | `[native code]` |
| 0.0% | 2.0ms | 0.0% | 2.0ms | `hasOwnProperty` | `[native code]` |
| 0.0% | 2.0ms | 0.0% | 0us | `callBoundIntrinsic` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2994` |
| 0.0% | 2.0ms | 0.0% | 0us | `GetIntrinsic` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2932` |
| 0.0% | 2.0ms | 0.0% | 0us | `node_modules/is-regex/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3044` |
| 0.0% | 2.0ms | 0.0% | 0us | `node_modules/util/util.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4301` |
| 0.0% | 2.0ms | 0.0% | 0us | `node_modules/is-generator-function/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3140` |
| 0.0% | 2.0ms | 0.0% | 0us | `node_modules/safe-regex-test/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3108` |
| 0.0% | 2.0ms | 0.0% | 0us | `lib/sinon/assert.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4514` |
| 0.0% | 2.0ms | 0.0% | 0us | `node_modules/util/support/types.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3682` |
| 0.0% | 2.0ms | 0.0% | 2.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.9ms | 0.0% | 0us | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 0.0% | 1.9ms | 0.0% | 0us | `async listSessionIds` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:240` |
| 0.0% | 1.9ms | 0.0% | 0us | `async list` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:65` |
| 0.0% | 1.9ms | 0.0% | 0us | `async listSessionIds` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:238` |
| 0.0% | 1.9ms | 0.0% | 0us | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:887` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `async list` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` |
| 0.0% | 1.9ms | 0.0% | 0us | `lib/sinon/mock-expectation.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10559` |
| 0.0% | 1.9ms | 0.0% | 0us | `lib/sinon/mock.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10802` |
| 0.0% | 1.9ms | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11111` |
| 0.0% | 1.9ms | 0.0% | 0us | `lib/sinon/stub.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10365` |
| 0.0% | 1.9ms | 0.0% | 0us | `lib/sinon/proxy.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9561` |
| 0.0% | 1.6ms | 0.0% | 1.6ms | `node:crypto` | `node:crypto:83` |
| 0.0% | 1.6ms | 0.0% | 0us | `Promise` | `[native code]` |
| 0.0% | 1.6ms | 0.0% | 0us | `complete` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:502` |
| 0.0% | 1.6ms | 0.0% | 0us | `submitAll` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:271` |
| 0.0% | 1.6ms | 0.0% | 1.6ms | `_applyTransaction` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.0% | 1.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:70` |
| 0.0% | 1.6ms | 0.0% | 0us | `createApp` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:230` |
| 0.0% | 1.6ms | 0.0% | 0us | `createScopedTestHost` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\test.ts:38` |
| 0.0% | 1.6ms | 0.0% | 0us | `provideScopeServices` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:159` |
| 0.0% | 1.6ms | 0.0% | 0us | `provideAll` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:320` |
| 0.0% | 1.6ms | 0.0% | 0us | `_pump` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:466` |
| 0.0% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:275` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:69` |
| 0.0% | 1.4ms | 0.0% | 0us | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:889` |
| 0.0% | 1.4ms | 0.0% | 1.4ms | `get sessionsScope` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` |
| 0.0% | 1.3ms | 0.0% | 0us | `_string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:7` |
| 0.0% | 1.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\isoDateTime.ts:7` |
| 0.0% | 1.3ms | 0.0% | 0us | `ZodString` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:9` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\log-92e88543.cjs.js:3` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `Sandbox` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/sinon.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11752` |
| 0.0% | 1.0ms | 0.0% | 0us | `createApi` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11701` |
| 0.0% | 1.0ms | 0.0% | 0us | `node_modules/@sinonjs/commons/lib/type-of.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:405` |
| 0.0% | 1.0ms | 0.0% | 0us | `node_modules/type-detect/type-detect.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:286` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/sinon/behavior.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:642` |
| 0.0% | 1.0ms | 0.0% | 0us | `node_modules/@sinonjs/commons/lib/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:439` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:286` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` |
| 0.0% | 1.0ms | 0.0% | 0us | `node_modules/diff/libcjs/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9290` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/sinon/spy-formatters.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9410` |
| 0.0% | 979us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:944` |
| 0.0% | 979us | 0.0% | 0us | `Schema` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:837` |
| 0.0% | 974us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\file\fileService.ts:14` |
| 0.0% | 974us | 0.0% | 0us | `ZodNumberFormat` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 974us | 0.0% | 0us | `_int` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:319` |
| 0.0% | 974us | 0.0% | 974us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.0% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:373` |
| 0.0% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:396` |
| 0.0% | 936us | 0.0% | 0us | `node_modules/@sinonjs/fake-timers/src/fake-timers-src.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4796` |
| 0.0% | 936us | 0.0% | 0us | `lib/sinon/util/fake-timers.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:6606` |
| 0.0% | 936us | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11110` |
| 0.0% | 908us | 0.0% | 0us | `getSupportsColor` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7391` |
| 0.0% | 908us | 0.0% | 0us | `lib/sinon/spy-formatters.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9439` |
| 0.0% | 908us | 0.0% | 0us | `WriteStream` | `internal:fs/streams:201` |
| 0.0% | 908us | 0.0% | 0us | `(anonymous)` | `[native code]` |
| 0.0% | 908us | 0.0% | 0us | `Colorizer` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7400` |
| 0.0% | 908us | 0.0% | 908us | `getStreamOptions` | `internal:fs/streams` |
| 0.0% | 865us | 0.0% | 865us | `get length` | `[native code]` |
| 0.0% | 865us | 0.0% | 0us | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:50` |

## Function Details

### `bytes`
`[native code]` | Self: 22.5% (3.04s) | Total: 22.5% (3.04s) | Samples: 308

**Called by:**
- `async read` (308)

### `normalizeWindowsPath`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` | Self: 13.0% (1.75s) | Total: 15.3% (2.07s) | Samples: 160

**Called by:**
- `normalize` (191)

**Calls:**
- `(anonymous)` (30)
- `/^[A-Za-z]:\//` (1)

### `file`
`[native code]` | Self: 9.1% (1.24s) | Total: 9.1% (1.24s) | Samples: 116

**Called by:**
- `async read` (116)

### `stat`
`[native code]` | Self: 8.5% (1.15s) | Total: 8.5% (1.15s) | Samples: 89

**Called by:**
- `async wrapped` (81)
- `async stat` (8)

### `mkdir`
`[native code]` | Self: 5.3% (720.9ms) | Total: 5.3% (720.9ms) | Samples: 12

**Called by:**
- `async mkdir` (12)

### `normalizeString`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:146` | Self: 4.8% (653.9ms) | Total: 4.8% (653.9ms) | Samples: 61

**Called by:**
- `normalize` (61)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:63` | Self: 4.3% (586.9ms) | Total: 4.3% (586.9ms) | Samples: 40

**Called by:**
- `async read` (40)

### `parse`
`[native code]` | Self: 4.2% (574.0ms) | Total: 4.2% (574.0ms) | Samples: 59

**Called by:**
- `async get` (59)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:45` | Self: 2.8% (382.9ms) | Total: 2.8% (386.8ms) | Samples: 33

**Called by:**
- `async read` (34)

**Calls:**
- `/^[A-Za-z]:$/` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` | Self: 2.2% (305.8ms) | Total: 2.2% (305.8ms) | Samples: 30

**Called by:**
- `normalizeWindowsPath` (30)

### `normalizeString`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:144` | Self: 1.8% (247.0ms) | Total: 1.8% (247.0ms) | Samples: 26

**Called by:**
- `normalize` (26)

### `isAbsolute`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:161` | Self: 1.6% (222.9ms) | Total: 1.7% (230.9ms) | Samples: 19

**Called by:**
- `normalize` (18)
- `normalize` (3)

**Calls:**
- `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/` (2)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:32` | Self: 1.5% (211.0ms) | Total: 1.5% (211.0ms) | Samples: 21

**Called by:**
- `async read` (21)

### `async mkdir`
`node:fs/promises:247` | Self: 1.5% (203.2ms) | Total: 6.8% (924.1ms) | Samples: 3

**Called by:**
- `(module)` (15)

**Calls:**
- `mkdir` (12)

### `stringify`
`[native code]` | Self: 1.1% (159.2ms) | Total: 1.1% (159.2ms) | Samples: 4

**Called by:**
- `(module)` (4)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:875` | Self: 1.1% (157.9ms) | Total: 1.1% (157.9ms) | Samples: 18

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:64` | Self: 1.0% (139.2ms) | Total: 1.0% (139.2ms) | Samples: 17

**Called by:**
- `async read` (17)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:262` | Self: 0.9% (128.8ms) | Total: 2.4% (336.1ms) | Samples: 10

**Calls:**
- `normalizeSessionDirs` (9)
- `normalizeSessionDirs` (3)
- `normalizeSessionDirs` (1)
- `normalizeSessionDirs` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` | Self: 0.9% (122.2ms) | Total: 0.9% (122.2ms) | Samples: 10

**Called by:**
- `async readSessionSummary` (8)
- `async collectAuthoritative` (2)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:251` | Self: 0.8% (108.7ms) | Total: 0.8% (108.7ms) | Samples: 10

**Called by:**
- `async readSessionSummary` (3)

### `join`
`[native code]` | Self: 0.7% (106.5ms) | Total: 0.7% (106.5ms) | Samples: 5

**Called by:**
- `(module)` (3)
- `bound join` (1)
- `(module)` (1)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:43` | Self: 0.7% (101.8ms) | Total: 0.9% (128.5ms) | Samples: 1

**Called by:**
- `async readSessionSummary` (3)

**Calls:**
- `cloneObject` (2)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` | Self: 0.7% (98.0ms) | Total: 0.7% (98.0ms) | Samples: 3

**Called by:**
- `async read` (3)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` | Self: 0.7% (96.6ms) | Total: 0.7% (96.6ms) | Samples: 6

**Called by:**
- `async get` (5)
- `async readMeta` (1)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:34` | Self: 0.6% (88.2ms) | Total: 35.3% (4.77s) | Samples: 7

**Called by:**
- `async read` (431)

**Calls:**
- `normalize` (191)
- `normalize` (87)
- `join` (40)
- `normalize` (34)
- `normalize` (21)
- `normalize` (19)
- `join` (17)
- `normalize` (7)
- `join` (3)
- `normalize` (3)
- `join` (1)
- `join` (1)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:52` | Self: 0.6% (87.2ms) | Total: 68.4% (9.25s) | Samples: 4

**Called by:**
- `async get` (869)

**Calls:**
- `async read` (867)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:286` | Self: 0.4% (61.9ms) | Total: 35.8% (4.84s) | Samples: 5

**Called by:**
- `async collectAuthoritative` (477)

**Calls:**
- `async readSessionSummary` (460)
- `async readSessionSummary` (8)
- `async readSessionSummary` (3)
- `asyncFunctionDrive` (1)

### `filter`
`[native code]` | Self: 0.4% (59.7ms) | Total: 0.4% (59.7ms) | Samples: 3

**Called by:**
- `async listLegacy` (2)
- `Schema` (1)

### `asyncFunctionDrive`
`[native code]` | Self: 0.3% (51.8ms) | Total: 0.3% (51.8ms) | Samples: 8

**Called by:**
- `async read` (5)
- `async get` (1)
- `async readSessionSummary` (1)
- `async readMeta` (1)

### `copyDataProperties`
`[native code]` | Self: 0.3% (47.6ms) | Total: 0.3% (47.6ms) | Samples: 8

**Called by:**
- `normalizeSessionDirs` (8)

### `FileStorageService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` | Self: 0.3% (45.8ms) | Total: 0.3% (45.8ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `decode`
`[native code]` | Self: 0.3% (42.9ms) | Total: 0.3% (42.9ms) | Samples: 4

**Called by:**
- `decode` (4)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:51` | Self: 0.3% (41.8ms) | Total: 67.7% (9.16s) | Samples: 5

**Called by:**
- `async get` (867)

**Calls:**
- `async read` (431)
- `async read` (426)
- `asyncFunctionDrive` (5)

### `async readMeta`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:296` | Self: 0.3% (40.7ms) | Total: 69.1% (9.35s) | Samples: 4

**Called by:**
- `async readSessionSummary` (885)

**Calls:**
- `async readMeta` (880)
- `asyncFunctionDrive` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:28` | Self: 0.2% (39.9ms) | Total: 0.2% (39.9ms) | Samples: 7

**Called by:**
- `async read` (7)

### `writeFile`
`[native code]` | Self: 0.2% (38.3ms) | Total: 0.2% (38.3ms) | Samples: 4

**Called by:**
- `bound writeFile` (4)

### `anonymous`
`[native code]` | Self: 0.2% (35.3ms) | Total: 0.6% (83.8ms) | Samples: 5

**Called by:**
- `require` (5)
- `node:crypto` (1)
- `node:events` (1)
- `node:fs/promises` (1)
- `internal:streams/readable` (1)
- `internal:streams/duplex` (1)
- `internal:streams/transform` (1)
- `bound require` (1)
- `internal:streams/lazy_transform` (1)

**Calls:**
- `(anonymous)` (2)
- `(anonymous)` (1)
- `node:events` (1)
- `internal:streams/readable` (1)
- `internal:streams/duplex` (1)
- `internal:streams/transform` (1)
- `internal:streams/lazy_transform` (1)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:38` | Self: 0.2% (31.7ms) | Total: 31.9% (4.31s) | Samples: 2

**Called by:**
- `async read` (426)

**Calls:**
- `bytes` (308)
- `file` (116)

### `async writeFile`
`node:fs/promises:190` | Self: 0.2% (27.3ms) | Total: 0.4% (65.7ms) | Samples: 1

**Called by:**
- `(module)` (5)

**Calls:**
- `bound writeFile` (4)

### `cloneObject`
`[native code]` | Self: 0.1% (26.7ms) | Total: 0.1% (26.7ms) | Samples: 2

**Called by:**
- `normalizeSessionDirs` (2)

### `toSorted`
`[native code]` | Self: 0.1% (24.5ms) | Total: 0.1% (24.5ms) | Samples: 6

**Called by:**
- `async listLegacy` (6)

### `async writeFile`
`node:fs/promises:191` | Self: 0.1% (22.6ms) | Total: 0.1% (22.6ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:64` | Self: 0.1% (19.8ms) | Total: 68.6% (9.28s) | Samples: 4

**Called by:**
- `async readMeta` (879)

**Calls:**
- `async get` (869)
- `async get` (5)
- `asyncFunctionDrive` (1)

### `recoverCwd`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` | Self: 0.1% (14.0ms) | Total: 0.1% (14.0ms) | Samples: 1

**Called by:**
- `async readSessionSummary` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:33` | Self: 0.0% (11.9ms) | Total: 1.4% (189.9ms) | Samples: 1

**Called by:**
- `async read` (19)

**Calls:**
- `isAbsolute` (18)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:47` | Self: 0.0% (11.7ms) | Total: 0.0% (11.7ms) | Samples: 1

**Called by:**
- `async readSessionSummary` (1)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:45` | Self: 0.0% (11.1ms) | Total: 0.4% (58.8ms) | Samples: 1

**Called by:**
- `async readSessionSummary` (9)

**Calls:**
- `copyDataProperties` (8)

### `/^[A-Za-z]:\//`
`[native code]` | Self: 0.0% (10.7ms) | Total: 0.0% (10.7ms) | Samples: 1

**Called by:**
- `normalizeWindowsPath` (1)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:892` | Self: 0.0% (10.0ms) | Total: 36.2% (4.89s) | Samples: 1

**Calls:**
- `async readSessionSummary` (477)
- `async readSessionSummary` (2)

### `(unknown)`
`[native code]` | Self: 0.0% (9.6ms) | Total: 0.1% (19.2ms) | Samples: 1

**Called by:**
- `(unknown)` (1)

**Calls:**
- `(unknown)` (1)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:899` | Self: 0.0% (9.1ms) | Total: 0.1% (17.3ms) | Samples: 1

**Calls:**
- `push` (1)

### `push`
`[native code]` | Self: 0.0% (8.1ms) | Total: 0.0% (8.1ms) | Samples: 1

**Called by:**
- `async collectAuthoritative` (1)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:42` | Self: 0.0% (8.0ms) | Total: 0.0% (8.0ms) | Samples: 1

**Called by:**
- `async readSessionSummary` (1)

### `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/`
`[native code]` | Self: 0.0% (7.9ms) | Total: 0.0% (7.9ms) | Samples: 2

**Called by:**
- `isAbsolute` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` | Self: 0.0% (7.5ms) | Total: 0.0% (7.5ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:42` | Self: 0.0% (4.6ms) | Total: 0.0% (4.6ms) | Samples: 1

### `/^[A-Za-z]:$/`
`[native code]` | Self: 0.0% (3.9ms) | Total: 0.0% (3.9ms) | Samples: 1

**Called by:**
- `normalize` (1)

### `async mkdir`
`node:fs/promises:248` | Self: 0.0% (3.6ms) | Total: 0.0% (3.6ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:58` | Self: 0.0% (3.5ms) | Total: 0.0% (3.5ms) | Samples: 1

**Called by:**
- `async read` (1)

### `async wrapped`
`node:fs/promises:248` | Self: 0.0% (3.1ms) | Total: 0.0% (3.1ms) | Samples: 2

**Called by:**
- `async read` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\config\tomlWriteback.ts:212` | Self: 0.0% (3.0ms) | Total: 0.0% (3.0ms) | Samples: 1

### `hasOwnProperty`
`[native code]` | Self: 0.0% (2.0ms) | Total: 0.0% (2.0ms) | Samples: 1

**Called by:**
- `bound call` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (2.0ms) | Total: 0.0% (2.0ms) | Samples: 2

**Called by:**
- `(anonymous)` (1)
- `node_modules/diff/libcjs/index.js` (1)

### `async list`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` | Self: 0.0% (1.9ms) | Total: 0.0% (1.9ms) | Samples: 1

**Called by:**
- `async list` (1)

### `node:crypto`
`node:crypto:83` | Self: 0.0% (1.6ms) | Total: 0.0% (1.6ms) | Samples: 1

### `_applyTransaction`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` | Self: 0.0% (1.6ms) | Total: 0.0% (1.6ms) | Samples: 1

**Called by:**
- `complete` (1)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:69` | Self: 0.0% (1.5ms) | Total: 0.0% (1.5ms) | Samples: 1

**Called by:**
- `async read` (1)

### `get sessionsScope`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` | Self: 0.0% (1.4ms) | Total: 0.0% (1.4ms) | Samples: 1

**Called by:**
- `async collectAuthoritative` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:7` | Self: 0.0% (1.3ms) | Total: 0.0% (1.3ms) | Samples: 1

**Called by:**
- `ZodString` (1)

### `require`
`[native code]` | Self: 0.0% (1.1ms) | Total: 0.3% (52.1ms) | Samples: 1

**Called by:**
- `bound require` (6)

**Calls:**
- `anonymous` (5)

### `Sandbox`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `createApi` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` | Self: 0.0% (974us) | Total: 0.0% (974us) | Samples: 1

**Called by:**
- `init` (1)

### `getStreamOptions`
`internal:fs/streams` | Self: 0.0% (908us) | Total: 0.0% (908us) | Samples: 1

**Called by:**
- `WriteStream` (1)

### `get length`
`[native code]` | Self: 0.0% (865us) | Total: 0.0% (865us) | Samples: 1

**Called by:**
- `async read` (1)

### `lib/sinon/spy-formatters.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9439` | Self: 0.0% (0us) | Total: 0.0% (908us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `Colorizer` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\log-92e88543.cjs.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `node_modules/@sinonjs/fake-timers/src/fake-timers-src.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4796` | Self: 0.0% (0us) | Total: 0.0% (936us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `bound require` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:259` | Self: 0.0% (0us) | Total: 0.1% (14.0ms) | Samples: 0

**Calls:**
- `recoverCwd` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:35` | Self: 0.0% (0us) | Total: 6.6% (901.0ms) | Samples: 0

**Called by:**
- `async read` (87)

**Calls:**
- `normalizeString` (61)
- `normalizeString` (26)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` | Self: 0.0% (0us) | Total: 0.0% (4.9ms) | Samples: 0

**Called by:**
- `__require2` (4)

**Calls:**
- `__require2` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:396` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `node_modules/@sinonjs/commons/lib/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:439` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/sinon-esm.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` | Self: 0.0% (0us) | Total: 0.0% (7.0ms) | Samples: 0

**Called by:**
- `__require2` (6)

**Calls:**
- `__require2` (6)

### `(anonymous)`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (908us) | Samples: 0

**Called by:**
- `getSupportsColor` (1)

**Calls:**
- `WriteStream` (1)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:55` | Self: 0.0% (0us) | Total: 4.5% (617.0ms) | Samples: 0

**Calls:**
- `parse` (59)
- `decode` (4)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:46` | Self: 0.0% (0us) | Total: 8.5% (1.15s) | Samples: 0

**Calls:**
- `async wrapped` (81)
- `async stat` (8)
- `async wrapped` (2)

### `createApp`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:230` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `createScopedTestHost` (1)

**Calls:**
- `provideScopeServices` (1)

### `provideAll`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:320` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `provideScopeServices` (1)

**Calls:**
- `submitAll` (1)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 0.0% (4.3ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:275` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `Promise` (1)

**Calls:**
- `_pump` (1)

### `_string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodString` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:48` | Self: 0.0% (0us) | Total: 0.5% (73.5ms) | Samples: 0

**Calls:**
- `join` (3)
- `bound join` (1)

### `Colorizer`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7400` | Self: 0.0% (0us) | Total: 0.0% (908us) | Samples: 0

**Called by:**
- `lib/sinon/spy-formatters.js` (1)

**Calls:**
- `getSupportsColor` (1)

### `lib/sinon/mock-expectation.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10559` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `lib/sinon/mock.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10802` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `bound writeFile`
`[native code]` | Self: 0.0% (0us) | Total: 0.2% (38.3ms) | Samples: 0

**Called by:**
- `async writeFile` (4)

**Calls:**
- `writeFile` (4)

### `async listSessionIds`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:240` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `async collectAuthoritative` (1)

**Calls:**
- `async listSessionIds` (1)

### `bound require`
`[native code]` | Self: 0.0% (0us) | Total: 0.3% (53.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)
- `(anonymous)` (2)
- `node_modules/@sinonjs/fake-timers/src/fake-timers-src.js` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `require` (6)
- `anonymous` (1)

### `lib/sinon/behavior.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:642` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` | Self: 0.0% (0us) | Total: 0.0% (7.0ms) | Samples: 0

**Calls:**
- `__require2` (6)

### `WriteStream`
`internal:fs/streams:201` | Self: 0.0% (0us) | Total: 0.0% (908us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `getStreamOptions` (1)

### `node_modules/type-detect/type-detect.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:286` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `(anonymous)` (1)

### `lib/sinon/create-sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` | Self: 0.0% (0us) | Total: 0.0% (4.9ms) | Samples: 0

**Called by:**
- `__require2` (4)

**Calls:**
- `__require2` (4)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:889` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Calls:**
- `get sessionsScope` (1)

### `GetIntrinsic`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2932` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `callBoundIntrinsic` (1)

**Calls:**
- `getBaseIntrinsic2` (1)

### `node_modules/is-regex/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3044` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `callBoundIntrinsic` (1)

### `Schema`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:837` | Self: 0.0% (0us) | Total: 0.0% (979us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `filter` (1)

### `_pump`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:466` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `complete` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 0.0% (4.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `node_modules/@sinonjs/commons/lib/type-of.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:405` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11111` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `ZodString`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `_string` (1)

**Calls:**
- `init` (1)

### `async list`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:65` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `async listSessionIds` (1)

**Calls:**
- `async list` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:51` | Self: 0.0% (0us) | Total: 0.2% (33.0ms) | Samples: 0

**Calls:**
- `join` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:252` | Self: 0.0% (0us) | Total: 69.1% (9.35s) | Samples: 0

**Called by:**
- `async readSessionSummary` (460)

**Calls:**
- `async readMeta` (885)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\isoDateTime.ts:7` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Calls:**
- `_string` (1)

### `node_modules/diff/libcjs/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9290` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `(anonymous)` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:54` | Self: 0.0% (0us) | Total: 0.3% (52.9ms) | Samples: 0

**Called by:**
- `async read` (3)

**Calls:**
- `isAbsolute` (3)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:49` | Self: 0.0% (0us) | Total: 6.8% (927.8ms) | Samples: 0

**Calls:**
- `async mkdir` (15)
- `async mkdir` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:70` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Calls:**
- `createScopedTestHost` (1)

### `async readMeta`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:294` | Self: 0.0% (0us) | Total: 68.8% (9.30s) | Samples: 0

**Called by:**
- `async readMeta` (880)

**Calls:**
- `async get` (879)
- `async get` (1)

### `async wrapped`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 7.7% (1.04s) | Samples: 0

**Called by:**
- `async read` (81)

**Calls:**
- `stat` (81)

### `_int`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:319` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `ZodNumberFormat` (1)

### `getSupportsColor`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7391` | Self: 0.0% (0us) | Total: 0.0% (908us) | Samples: 0

**Called by:**
- `Colorizer` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\file\fileService.ts:14` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `provideScopeServices`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:159` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `createApp` (1)

**Calls:**
- `provideAll` (1)

### `async listLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:755` | Self: 0.0% (0us) | Total: 0.1% (24.5ms) | Samples: 0

**Calls:**
- `toSorted` (6)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11110` | Self: 0.0% (0us) | Total: 0.0% (936us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `createApi`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11701` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `lib/sinon.js` (1)

**Calls:**
- `Sandbox` (1)

### `lib/sinon.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11752` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `createApi` (1)

### `bound join`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (10.8ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `join` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 0.0% (4.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:50` | Self: 0.0% (0us) | Total: 0.0% (865us) | Samples: 0

**Calls:**
- `get length` (1)

### `lib/sinon.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` | Self: 0.0% (0us) | Total: 0.0% (5.9ms) | Samples: 0

**Called by:**
- `__require2` (5)

**Calls:**
- `__require2` (5)

### `createScopedTestHost`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\test.ts:38` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `createApp` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` | Self: 0.0% (0us) | Total: 0.1% (24.9ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:944` | Self: 0.0% (0us) | Total: 0.0% (979us) | Samples: 0

**Calls:**
- `Schema` (1)

### `callBoundIntrinsic`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2994` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `node_modules/is-regex/index.js` (1)

**Calls:**
- `GetIntrinsic` (1)

### `lib/sinon/util/fake-timers.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:6606` | Self: 0.0% (0us) | Total: 0.0% (936us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:286` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `node_modules/type-detect/type-detect.js` (1)

**Calls:**
- `(anonymous)` (1)

### `node:events`
`node:events:10` | Self: 0.0% (0us) | Total: 0.0% (5.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `getBaseIntrinsic2`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2900` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `GetIntrinsic` (1)

**Calls:**
- `bound call` (1)

### `lib/sinon/proxy.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9561` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `ZodNumberFormat` (1)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (1)
- `(anonymous)` (1)

### `ZodNumberFormat`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Called by:**
- `_int` (1)

**Calls:**
- `init` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11109` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `decode`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:27` | Self: 0.0% (0us) | Total: 0.3% (42.9ms) | Samples: 0

**Called by:**
- `async get` (4)

**Calls:**
- `decode` (4)

### `bound call`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `getBaseIntrinsic2` (1)

**Calls:**
- `hasOwnProperty` (1)

### `node_modules/util/util.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4301` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/sinon/spy-formatters.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9410` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `node:fs/promises`
`node:fs/promises:2` | Self: 0.0% (0us) | Total: 0.0% (5.1ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` | Self: 0.0% (0us) | Total: 0.1% (24.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `internal:streams/transform`
`internal:streams/transform:2` | Self: 0.0% (0us) | Total: 0.0% (4.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `submitAll`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:271` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `provideAll` (1)

**Calls:**
- `Promise` (1)

### `lib/sinon/assert.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4514` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:50` | Self: 0.0% (0us) | Total: 0.6% (88.3ms) | Samples: 0

**Calls:**
- `async writeFile` (5)
- `async writeFile` (1)

### `complete`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:502` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `_pump` (1)

**Calls:**
- `_applyTransaction` (1)

### `async listLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:750` | Self: 0.0% (0us) | Total: 0.4% (58.7ms) | Samples: 0

**Calls:**
- `filter` (2)

### `async stat`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 0.7% (105.3ms) | Samples: 0

**Called by:**
- `async read` (8)

**Calls:**
- `stat` (8)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:887` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Calls:**
- `async listSessionIds` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:31` | Self: 0.0% (0us) | Total: 15.3% (2.07s) | Samples: 0

**Called by:**
- `async read` (191)

**Calls:**
- `normalizeWindowsPath` (191)

### `async listSessionIds`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:238` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `async listSessionIds` (1)

**Calls:**
- `async list` (1)

### `node_modules/is-generator-function/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3140` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `__require2`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` | Self: 0.0% (0us) | Total: 0.4% (58.9ms) | Samples: 0

**Called by:**
- `lib/sinon-esm.js` (6)
- `(module)` (6)
- `lib/sinon.js` (5)
- `lib/sinon/create-sandbox.js` (4)
- `lib/create-sinon-api.js` (4)
- `lib/sinon/mock.js` (2)
- `lib/sinon/sandbox.js` (2)
- `lib/sinon/mock-expectation.js` (2)
- `lib/sinon/proxy.js` (2)
- `lib/sinon/stub.js` (2)
- `lib/sinon/util/fake-timers.js` (1)
- `node_modules/is-generator-function/index.js` (1)
- `node_modules/@sinonjs/commons/lib/index.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/safe-regex-test/index.js` (1)
- `lib/create-sinon-api.js` (1)
- `lib/sinon/assert.js` (1)
- `node_modules/@sinonjs/commons/lib/type-of.js` (1)
- `lib/sinon/sandbox.js` (1)
- `node_modules/util/support/types.js` (1)
- `node_modules/util/util.js` (1)
- `lib/sinon/sandbox.js` (1)
- `lib/sinon/spy-formatters.js` (1)

**Calls:**
- `lib/sinon-esm.js` (6)
- `lib/sinon.js` (5)
- `lib/sinon/create-sandbox.js` (4)
- `lib/create-sinon-api.js` (4)
- `lib/sinon/mock.js` (2)
- `lib/sinon/mock-expectation.js` (2)
- `lib/sinon/sandbox.js` (2)
- `lib/sinon/proxy.js` (2)
- `lib/sinon/stub.js` (2)
- `lib/sinon/util/fake-timers.js` (1)
- `node_modules/is-generator-function/index.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/type-detect/type-detect.js` (1)
- `node_modules/safe-regex-test/index.js` (1)
- `lib/sinon/spy-formatters.js` (1)
- `node_modules/@sinonjs/commons/lib/type-of.js` (1)
- `node_modules/util/util.js` (1)
- `lib/sinon/spy-formatters.js` (1)
- `node_modules/@sinonjs/fake-timers/src/fake-timers-src.js` (1)
- `node_modules/is-regex/index.js` (1)
- `node_modules/diff/libcjs/index.js` (1)
- `node_modules/@sinonjs/commons/lib/index.js` (1)
- `lib/create-sinon-api.js` (1)
- `lib/sinon/assert.js` (1)
- `lib/sinon/sandbox.js` (1)
- `node_modules/util/support/types.js` (1)
- `lib/sinon.js` (1)
- `lib/sinon/sandbox.js` (1)

### `Promise`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `submitAll` (1)

**Calls:**
- `(anonymous)` (1)

### `internal:streams/readable`
`internal:streams/readable:2` | Self: 0.0% (0us) | Total: 0.0% (4.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `node_modules/util/support/types.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3682` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:69` | Self: 0.0% (0us) | Total: 0.3% (45.8ms) | Samples: 0

**Calls:**
- `FileStorageService` (1)

### `node_modules/safe-regex-test/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3108` | Self: 0.0% (0us) | Total: 0.0% (2.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:373` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_int` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:9` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `lib/sinon/stub.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10365` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:52` | Self: 0.0% (0us) | Total: 1.1% (159.2ms) | Samples: 0

**Calls:**
- `stringify` (4)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:24` | Self: 0.0% (0us) | Total: 0.0% (7.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 54.5% | 7.37s | `[native code]` |
| 34.4% | 4.66s | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 3.5% | 476.7ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 1.9% | 260.0ms | `node:fs/promises` |
| 1.5% | 203.7ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` |
| 1.3% | 178.6ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` |
| 1.1% | 161.9ms | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` |
| 0.9% | 132.9ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts` |
| 0.3% | 47.7ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` |
| 0.0% | 7.5ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` |
| 0.0% | 4.6ms | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts` |
| 0.0% | 3.0ms | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 3.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\config\tomlWriteback.ts` |
| 0.0% | 1.6ms | `node:crypto` |
| 0.0% | 1.6ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.0% | 1.3ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` |
| 0.0% | 974us | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.0% | 908us | `internal:fs/streams` |
