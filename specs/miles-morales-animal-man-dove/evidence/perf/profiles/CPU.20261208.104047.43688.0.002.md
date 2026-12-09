# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 7.88s | 863 | 1.0ms | 186 |

**Top 10:** `bytes` 28.3%, `file` 11.6%, `normalizeWindowsPath` 10.8%, `stat` 6.7%, `parse` 5.6%, `normalizeString` 3.7%, `normalize` 3.7%, `(anonymous)` 3.0%, `normalizeString` 2.7%, `join` 2.2%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 28.3% | 2.23s | 28.3% | 2.23s | `bytes` | `[native code]` |
| 11.6% | 919.0ms | 11.6% | 919.0ms | `file` | `[native code]` |
| 10.8% | 857.6ms | 13.8% | 1.09s | `normalizeWindowsPath` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 6.7% | 532.6ms | 6.7% | 532.6ms | `stat` | `[native code]` |
| 5.6% | 442.3ms | 5.6% | 442.3ms | `parse` | `[native code]` |
| 3.7% | 298.5ms | 3.7% | 298.5ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:146` |
| 3.7% | 293.0ms | 3.7% | 293.0ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:45` |
| 3.0% | 237.8ms | 3.0% | 237.8ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 2.7% | 215.2ms | 2.7% | 215.2ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:144` |
| 2.2% | 178.8ms | 2.2% | 178.8ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:63` |
| 1.4% | 113.0ms | 1.4% | 113.0ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:32` |
| 1.3% | 107.9ms | 1.3% | 107.9ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:64` |
| 1.2% | 98.3ms | 1.2% | 98.3ms | `stringify` | `[native code]` |
| 1.2% | 97.2ms | 1.2% | 97.2ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:40` |
| 1.0% | 81.6ms | 1.1% | 94.5ms | `isAbsolute` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:161` |
| 1.0% | 80.3ms | 1.1% | 90.6ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:875` |
| 0.9% | 74.8ms | 73.7% | 5.82s | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:64` |
| 0.9% | 74.6ms | 0.9% | 74.6ms | `decode` | `[native code]` |
| 0.8% | 69.2ms | 73.2% | 5.77s | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:51` |
| 0.8% | 67.9ms | 0.8% | 67.9ms | `asyncFunctionDrive` | `[native code]` |
| 0.7% | 57.0ms | 0.7% | 57.0ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:251` |
| 0.6% | 55.0ms | 0.6% | 55.0ms | `cloneObject` | `[native code]` |
| 0.6% | 53.7ms | 0.6% | 53.7ms | `async wrapped` | `node:fs/promises:248` |
| 0.5% | 46.8ms | 31.5% | 2.48s | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:34` |
| 0.5% | 45.1ms | 0.5% | 45.1ms | `copyDataProperties` | `[native code]` |
| 0.5% | 43.5ms | 0.5% | 43.5ms | `buildSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:173` |
| 0.5% | 41.1ms | 0.5% | 41.1ms | `async mkdir` | `node:fs/promises:247` |
| 0.4% | 38.7ms | 0.8% | 64.9ms | `anonymous` | `[native code]` |
| 0.4% | 36.2ms | 74.3% | 5.86s | `async readMeta` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:296` |
| 0.4% | 32.8ms | 41.7% | 3.29s | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:892` |
| 0.3% | 30.2ms | 0.8% | 68.7ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:45` |
| 0.3% | 29.9ms | 0.3% | 29.9ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:42` |
| 0.3% | 29.5ms | 0.3% | 29.5ms | `writeFile` | `[native code]` |
| 0.3% | 25.8ms | 0.3% | 25.8ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:28` |
| 0.3% | 24.7ms | 0.4% | 35.0ms | `async withReadModel` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:519` |
| 0.2% | 20.9ms | 0.2% | 20.9ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` |
| 0.2% | 19.5ms | 40.2% | 3.17s | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:38` |
| 0.2% | 18.6ms | 72.8% | 5.75s | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:52` |
| 0.2% | 17.8ms | 0.2% | 17.8ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:69` |
| 0.1% | 14.0ms | 0.4% | 34.9ms | `filter` | `[native code]` |
| 0.1% | 12.9ms | 0.1% | 12.9ms | `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/` | `[native code]` |
| 0.1% | 12.2ms | 0.1% | 12.2ms | `buildSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:185` |
| 0.1% | 10.6ms | 0.1% | 10.6ms | `now` | `[native code]` |
| 0.1% | 10.3ms | 0.1% | 10.3ms | `async ISessionProjectInfo` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:787` |
| 0.1% | 8.4ms | 0.1% | 8.4ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:75` |
| 0.1% | 8.2ms | 0.1% | 8.2ms | `lib/sinon/behavior.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 7.1ms | 0.0% | 7.1ms | `async listSessionIds` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.0% | 6.5ms | 0.0% | 6.5ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.0% | 6.3ms | 0.0% | 6.3ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:113` |
| 0.0% | 6.3ms | 0.1% | 12.6ms | `(unknown)` | `[native code]` |
| 0.0% | 5.6ms | 0.0% | 5.6ms | `toSorted` | `[native code]` |
| 0.0% | 5.1ms | 0.0% | 5.1ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:72` |
| 0.0% | 3.2ms | 41.2% | 3.25s | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:286` |
| 0.0% | 2.9ms | 0.0% | 2.9ms | `readdir` | `[native code]` |
| 0.0% | 2.1ms | 0.0% | 2.1ms | `StateMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:43` |
| 0.0% | 1.8ms | 0.0% | 1.8ms | `pending` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\stubs.ts` |
| 0.0% | 1.7ms | 74.3% | 5.86s | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:252` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `node_modules/get-intrinsic/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.1ms | 2.0% | 161.6ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:262` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `lib/sinon/proxy-invoke.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `async list` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` |
| 0.0% | 959us | 0.0% | 959us | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` |
| 0.0% | 952us | 0.0% | 952us | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` |
| 0.0% | 947us | 0.0% | 947us | `_createServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` |
| 0.0% | 926us | 0.0% | 926us | `node_modules/set-function-length/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 906us | 0.0% | 906us | `visit` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts` |
| 0.0% | 901us | 0.0% | 901us | `registerScopedService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts` |
| 0.0% | 870us | 0.0% | 870us | `lib/sinon/util/core/export-async-behaviors.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:608` |
| 0.0% | 858us | 0.2% | 17.9ms | `async list` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:65` |
| 0.0% | 832us | 0.0% | 832us | `createBehavior` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 74.3% | 5.86s | 0.0% | 1.7ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:252` |
| 74.3% | 5.86s | 0.4% | 36.2ms | `async readMeta` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:296` |
| 73.7% | 5.82s | 0.9% | 74.8ms | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:64` |
| 73.7% | 5.82s | 0.0% | 0us | `async readMeta` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:294` |
| 73.2% | 5.77s | 0.8% | 69.2ms | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:51` |
| 72.8% | 5.75s | 0.2% | 18.6ms | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:52` |
| 41.7% | 3.29s | 0.4% | 32.8ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:892` |
| 41.2% | 3.25s | 0.0% | 3.2ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:286` |
| 40.2% | 3.17s | 0.2% | 19.5ms | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:38` |
| 31.5% | 2.48s | 0.5% | 46.8ms | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:34` |
| 28.3% | 2.23s | 28.3% | 2.23s | `bytes` | `[native code]` |
| 13.8% | 1.09s | 0.0% | 0us | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:31` |
| 13.8% | 1.09s | 10.8% | 857.6ms | `normalizeWindowsPath` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 11.6% | 919.0ms | 11.6% | 919.0ms | `file` | `[native code]` |
| 7.4% | 586.4ms | 0.0% | 0us | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:46` |
| 6.7% | 532.6ms | 6.7% | 532.6ms | `stat` | `[native code]` |
| 6.5% | 516.9ms | 0.0% | 0us | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:55` |
| 6.5% | 513.8ms | 0.0% | 0us | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:35` |
| 6.2% | 491.0ms | 0.0% | 0us | `async wrapped` | `node:fs/promises:247` |
| 5.6% | 442.3ms | 5.6% | 442.3ms | `parse` | `[native code]` |
| 3.7% | 298.5ms | 3.7% | 298.5ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:146` |
| 3.7% | 293.0ms | 3.7% | 293.0ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:45` |
| 3.0% | 237.8ms | 3.0% | 237.8ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` |
| 2.7% | 215.2ms | 2.7% | 215.2ms | `normalizeString` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:144` |
| 2.2% | 178.8ms | 2.2% | 178.8ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:63` |
| 2.0% | 161.6ms | 0.0% | 1.1ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:262` |
| 1.4% | 113.0ms | 1.4% | 113.0ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:32` |
| 1.3% | 107.9ms | 1.3% | 107.9ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:64` |
| 1.2% | 98.3ms | 1.2% | 98.3ms | `stringify` | `[native code]` |
| 1.2% | 97.2ms | 1.2% | 97.2ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:40` |
| 1.1% | 94.5ms | 1.0% | 81.6ms | `isAbsolute` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:161` |
| 1.1% | 94.5ms | 0.0% | 0us | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:33` |
| 1.1% | 90.6ms | 1.0% | 80.3ms | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:875` |
| 1.0% | 86.5ms | 0.0% | 0us | `__require2` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` |
| 0.9% | 74.6ms | 0.0% | 0us | `decode` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:27` |
| 0.9% | 74.6ms | 0.9% | 74.6ms | `decode` | `[native code]` |
| 0.8% | 68.7ms | 0.3% | 30.2ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:45` |
| 0.8% | 67.9ms | 0.8% | 67.9ms | `asyncFunctionDrive` | `[native code]` |
| 0.8% | 64.9ms | 0.4% | 38.7ms | `anonymous` | `[native code]` |
| 0.8% | 64.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:97` |
| 0.7% | 57.0ms | 0.7% | 57.0ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:251` |
| 0.7% | 55.7ms | 0.0% | 0us | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:272` |
| 0.6% | 55.0ms | 0.0% | 0us | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:43` |
| 0.6% | 55.0ms | 0.6% | 55.0ms | `cloneObject` | `[native code]` |
| 0.6% | 53.7ms | 0.6% | 53.7ms | `async wrapped` | `node:fs/promises:248` |
| 0.5% | 45.2ms | 0.0% | 0us | `async listLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:750` |
| 0.5% | 45.1ms | 0.5% | 45.1ms | `copyDataProperties` | `[native code]` |
| 0.5% | 43.5ms | 0.5% | 43.5ms | `buildSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:173` |
| 0.5% | 41.6ms | 0.0% | 0us | `async stat` | `node:fs/promises:247` |
| 0.5% | 41.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:49` |
| 0.5% | 41.1ms | 0.5% | 41.1ms | `async mkdir` | `node:fs/promises:247` |
| 0.4% | 35.0ms | 0.0% | 0us | `async listRecent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:455` |
| 0.4% | 35.0ms | 0.3% | 24.7ms | `async withReadModel` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:519` |
| 0.4% | 35.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:86` |
| 0.4% | 34.9ms | 0.1% | 14.0ms | `filter` | `[native code]` |
| 0.4% | 34.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:52` |
| 0.3% | 29.9ms | 0.3% | 29.9ms | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:42` |
| 0.3% | 29.5ms | 0.0% | 0us | `async writeFile` | `node:fs/promises:190` |
| 0.3% | 29.5ms | 0.0% | 0us | `bound writeFile` | `[native code]` |
| 0.3% | 29.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:50` |
| 0.3% | 29.5ms | 0.3% | 29.5ms | `writeFile` | `[native code]` |
| 0.3% | 25.8ms | 0.3% | 25.8ms | `normalize` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:28` |
| 0.3% | 25.0ms | 0.0% | 0us | `async listSessionIds` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:240` |
| 0.3% | 25.0ms | 0.0% | 0us | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:887` |
| 0.2% | 23.5ms | 0.0% | 0us | `node:stream` | `node:stream:2` |
| 0.2% | 20.9ms | 0.2% | 20.9ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` |
| 0.2% | 17.9ms | 0.0% | 858us | `async list` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:65` |
| 0.2% | 17.9ms | 0.0% | 0us | `async listSessionIds` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:238` |
| 0.2% | 17.8ms | 0.2% | 17.8ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:69` |
| 0.2% | 17.0ms | 0.0% | 0us | `async list` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:56` |
| 0.2% | 16.0ms | 0.0% | 0us | `async list` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:140` |
| 0.2% | 16.0ms | 0.0% | 0us | `async list` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:145` |
| 0.1% | 14.1ms | 0.0% | 0us | `lib/sinon-esm.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` |
| 0.1% | 14.1ms | 0.0% | 0us | `lib/sinon.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` |
| 0.1% | 14.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` |
| 0.1% | 12.9ms | 0.1% | 12.9ms | `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/` | `[native code]` |
| 0.1% | 12.6ms | 0.0% | 6.3ms | `(unknown)` | `[native code]` |
| 0.1% | 12.2ms | 0.1% | 12.2ms | `buildSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:185` |
| 0.1% | 10.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:87` |
| 0.1% | 10.6ms | 0.1% | 10.6ms | `now` | `[native code]` |
| 0.1% | 10.3ms | 0.0% | 0us | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:910` |
| 0.1% | 10.3ms | 0.1% | 10.3ms | `async ISessionProjectInfo` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:787` |
| 0.1% | 10.3ms | 0.0% | 0us | `async withReadModel` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:492` |
| 0.1% | 10.3ms | 0.0% | 0us | `async listLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:772` |
| 0.1% | 10.3ms | 0.0% | 0us | `async ISessionProjectInfo` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:791` |
| 0.1% | 9.0ms | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` |
| 0.1% | 8.4ms | 0.1% | 8.4ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:75` |
| 0.1% | 8.2ms | 0.1% | 8.2ms | `lib/sinon/behavior.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 7.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:70` |
| 0.0% | 7.2ms | 0.0% | 0us | `createScopedTestHost` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\test.ts:38` |
| 0.0% | 7.1ms | 0.0% | 7.1ms | `async listSessionIds` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.0% | 6.7ms | 0.0% | 0us | `normalizeSessionDirs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:46` |
| 0.0% | 6.5ms | 0.0% | 6.5ms | `async readSessionSummary` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 0.0% | 6.3ms | 0.0% | 6.3ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:113` |
| 0.0% | 6.3ms | 0.0% | 0us | `createApp` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:224` |
| 0.0% | 6.3ms | 0.0% | 0us | `InstantiationService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:196` |
| 0.0% | 6.3ms | 0.0% | 0us | `CascadeTree` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:117` |
| 0.0% | 6.0ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 0.0% | 5.9ms | 0.0% | 0us | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 0.0% | 5.6ms | 0.0% | 0us | `async listLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:755` |
| 0.0% | 5.6ms | 0.0% | 5.6ms | `toSorted` | `[native code]` |
| 0.0% | 5.1ms | 0.0% | 0us | `require` | `[native code]` |
| 0.0% | 5.1ms | 0.0% | 0us | `bound require` | `[native code]` |
| 0.0% | 5.1ms | 0.0% | 0us | `lib/sinon/create-sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` |
| 0.0% | 5.1ms | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` |
| 0.0% | 5.1ms | 0.0% | 5.1ms | `join` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:72` |
| 0.0% | 5.0ms | 0.0% | 0us | `internal:validators` | `internal:validators:2` |
| 0.0% | 5.0ms | 0.0% | 0us | `node:events` | `node:events:10` |
| 0.0% | 5.0ms | 0.0% | 0us | `node:fs/promises` | `node:fs/promises:2` |
| 0.0% | 4.8ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:2` |
| 0.0% | 4.8ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 0.0% | 2.9ms | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11111` |
| 0.0% | 2.9ms | 0.0% | 0us | `lib/sinon/mock.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10802` |
| 0.0% | 2.9ms | 0.0% | 2.9ms | `readdir` | `[native code]` |
| 0.0% | 2.9ms | 0.0% | 0us | `async readdir` | `node:fs/promises:247` |
| 0.0% | 2.1ms | 0.0% | 2.1ms | `StateMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js` |
| 0.0% | 2.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:292` |
| 0.0% | 2.1ms | 0.0% | 0us | `createMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:87` |
| 0.0% | 2.1ms | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11109` |
| 0.0% | 2.1ms | 0.0% | 0us | `lib/sinon/assert.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4514` |
| 0.0% | 2.1ms | 0.0% | 0us | `node_modules/util/util.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4301` |
| 0.0% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` |
| 0.0% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` |
| 0.0% | 1.9ms | 0.0% | 0us | `_string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` |
| 0.0% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` |
| 0.0% | 1.9ms | 0.0% | 0us | `ZodString` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\isoDateTime.ts:7` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:43` |
| 0.0% | 1.8ms | 0.0% | 0us | `lib/sinon/mock-expectation.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10559` |
| 0.0% | 1.8ms | 0.0% | 1.8ms | `pending` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\stubs.ts` |
| 0.0% | 1.8ms | 0.0% | 0us | `async collectAuthoritative` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:903` |
| 0.0% | 1.2ms | 0.0% | 0us | `node_modules/util/support/types.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3681` |
| 0.0% | 1.2ms | 0.0% | 0us | `node_modules/is-arguments/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3012` |
| 0.0% | 1.2ms | 0.0% | 0us | `node_modules/call-bound/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2988` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `node_modules/get-intrinsic/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.1ms | 0.0% | 0us | `lib/sinon/mock-expectation.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10555` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `lib/sinon/proxy-invoke.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:streams/destroy` | `internal:streams/destroy:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:streams/readable` | `internal:streams/readable:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:errors` | `internal:errors:2` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `async list` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` |
| 0.0% | 1.0ms | 0.0% | 0us | `Colorizer` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7400` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/sinon/spy-formatters.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9439` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/sinon/proxy.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9561` |
| 0.0% | 1.0ms | 0.0% | 0us | `getSupportsColor` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7391` |
| 0.0% | 1.0ms | 0.0% | 0us | `get WriteStream` | `node:fs:797` |
| 0.0% | 1.0ms | 0.0% | 0us | `lib/sinon/stub.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10365` |
| 0.0% | 959us | 0.0% | 959us | `async get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` |
| 0.0% | 957us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` |
| 0.0% | 952us | 0.0% | 952us | `async read` | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` |
| 0.0% | 947us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:80` |
| 0.0% | 947us | 0.0% | 0us | `_safeCreateAndCacheServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:835` |
| 0.0% | 947us | 0.0% | 0us | `_createAndCacheServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:902` |
| 0.0% | 947us | 0.0% | 0us | `invokeFunction` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:275` |
| 0.0% | 947us | 0.0% | 0us | `get` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:268` |
| 0.0% | 947us | 0.0% | 947us | `_createServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` |
| 0.0% | 926us | 0.0% | 0us | `node_modules/util/support/types.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3683` |
| 0.0% | 926us | 0.0% | 0us | `node_modules/which-typed-array/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3551` |
| 0.0% | 926us | 0.0% | 926us | `node_modules/set-function-length/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 926us | 0.0% | 0us | `node_modules/call-bind/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3524` |
| 0.0% | 906us | 0.0% | 0us | `Promise` | `[native code]` |
| 0.0% | 906us | 0.0% | 0us | `_applyTransaction` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:576` |
| 0.0% | 906us | 0.0% | 906us | `visit` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts` |
| 0.0% | 906us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:275` |
| 0.0% | 906us | 0.0% | 0us | `complete` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:502` |
| 0.0% | 906us | 0.0% | 0us | `reverseTopoOrder` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts:184` |
| 0.0% | 906us | 0.0% | 0us | `createApp` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:230` |
| 0.0% | 906us | 0.0% | 0us | `provideScopeServices` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:159` |
| 0.0% | 906us | 0.0% | 0us | `_pump` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:466` |
| 0.0% | 906us | 0.0% | 0us | `provideAll` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:320` |
| 0.0% | 906us | 0.0% | 0us | `submitAll` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:271` |
| 0.0% | 906us | 0.0% | 0us | `topoOrder` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts:178` |
| 0.0% | 901us | 0.0% | 901us | `registerScopedService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts` |
| 0.0% | 901us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\log\logService.ts:170` |
| 0.0% | 870us | 0.0% | 870us | `lib/sinon/util/core/export-async-behaviors.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:608` |
| 0.0% | 870us | 0.0% | 0us | `lib/sinon/behavior.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:645` |
| 0.0% | 832us | 0.0% | 0us | `bound call` | `[native code]` |
| 0.0% | 832us | 0.0% | 0us | `forEach` | `[native code]` |
| 0.0% | 832us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10540` |
| 0.0% | 832us | 0.0% | 0us | `lib/sinon/stub.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10538` |
| 0.0% | 832us | 0.0% | 832us | `createBehavior` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 832us | 0.0% | 0us | `addBehavior` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:838` |

## Function Details

### `bytes`
`[native code]` | Self: 28.3% (2.23s) | Total: 28.3% (2.23s) | Samples: 222

**Called by:**
- `async read` (222)

### `file`
`[native code]` | Self: 11.6% (919.0ms) | Total: 11.6% (919.0ms) | Samples: 95

**Called by:**
- `async read` (95)

### `normalizeWindowsPath`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` | Self: 10.8% (857.6ms) | Total: 13.8% (1.09s) | Samples: 117

**Called by:**
- `normalize` (146)

**Calls:**
- `(anonymous)` (29)

### `stat`
`[native code]` | Self: 6.7% (532.6ms) | Total: 6.7% (532.6ms) | Samples: 53

**Called by:**
- `async wrapped` (47)
- `async stat` (6)

### `parse`
`[native code]` | Self: 5.6% (442.3ms) | Total: 5.6% (442.3ms) | Samples: 46

**Called by:**
- `async get` (46)

### `normalizeString`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:146` | Self: 3.7% (298.5ms) | Total: 3.7% (298.5ms) | Samples: 39

**Called by:**
- `normalize` (39)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:45` | Self: 3.7% (293.0ms) | Total: 3.7% (293.0ms) | Samples: 26

**Called by:**
- `async read` (26)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:17` | Self: 3.0% (237.8ms) | Total: 3.0% (237.8ms) | Samples: 29

**Called by:**
- `normalizeWindowsPath` (29)

### `normalizeString`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:144` | Self: 2.7% (215.2ms) | Total: 2.7% (215.2ms) | Samples: 28

**Called by:**
- `normalize` (28)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:63` | Self: 2.2% (178.8ms) | Total: 2.2% (178.8ms) | Samples: 29

**Called by:**
- `async read` (29)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:32` | Self: 1.4% (113.0ms) | Total: 1.4% (113.0ms) | Samples: 16

**Called by:**
- `async read` (16)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:64` | Self: 1.3% (107.9ms) | Total: 1.3% (107.9ms) | Samples: 9

**Called by:**
- `async read` (9)

### `stringify`
`[native code]` | Self: 1.2% (98.3ms) | Total: 1.2% (98.3ms) | Samples: 2

**Called by:**
- `(module)` (1)
- `(module)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:40` | Self: 1.2% (97.2ms) | Total: 1.2% (97.2ms) | Samples: 1

### `isAbsolute`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:161` | Self: 1.0% (81.6ms) | Total: 1.1% (94.5ms) | Samples: 12

**Called by:**
- `normalize` (14)

**Calls:**
- `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/` (2)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:875` | Self: 1.0% (80.3ms) | Total: 1.1% (90.6ms) | Samples: 11

**Called by:**
- `async collectAuthoritative` (1)

**Calls:**
- `async ISessionProjectInfo` (1)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:64` | Self: 0.9% (74.8ms) | Total: 73.7% (5.82s) | Samples: 4

**Called by:**
- `async readMeta` (649)

**Calls:**
- `async get` (644)
- `async get` (1)

### `decode`
`[native code]` | Self: 0.9% (74.6ms) | Total: 0.9% (74.6ms) | Samples: 9

**Called by:**
- `decode` (9)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:51` | Self: 0.8% (69.2ms) | Total: 73.2% (5.77s) | Samples: 11

**Called by:**
- `async get` (642)

**Calls:**
- `async read` (318)
- `async read` (316)
- `asyncFunctionDrive` (4)
- `async read` (1)

### `asyncFunctionDrive`
`[native code]` | Self: 0.8% (67.9ms) | Total: 0.8% (67.9ms) | Samples: 5

**Called by:**
- `async read` (4)
- `async readMeta` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:251` | Self: 0.7% (57.0ms) | Total: 0.7% (57.0ms) | Samples: 9

**Called by:**
- `async readSessionSummary` (2)

### `cloneObject`
`[native code]` | Self: 0.6% (55.0ms) | Total: 0.6% (55.0ms) | Samples: 6

**Called by:**
- `normalizeSessionDirs` (6)

### `async wrapped`
`node:fs/promises:248` | Self: 0.6% (53.7ms) | Total: 0.6% (53.7ms) | Samples: 3

**Called by:**
- `async read` (3)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:34` | Self: 0.5% (46.8ms) | Total: 31.5% (2.48s) | Samples: 5

**Called by:**
- `async read` (316)

**Calls:**
- `normalize` (145)
- `normalize` (67)
- `join` (29)
- `normalize` (26)
- `normalize` (16)
- `normalize` (14)
- `join` (9)
- `join` (2)
- `normalize` (1)
- `join` (1)
- `join` (1)

### `copyDataProperties`
`[native code]` | Self: 0.5% (45.1ms) | Total: 0.5% (45.1ms) | Samples: 5

**Called by:**
- `normalizeSessionDirs` (4)
- `normalizeSessionDirs` (1)

### `buildSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:173` | Self: 0.5% (43.5ms) | Total: 0.5% (43.5ms) | Samples: 3

**Called by:**
- `async readSessionSummary` (3)

### `async mkdir`
`node:fs/promises:247` | Self: 0.5% (41.1ms) | Total: 0.5% (41.1ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `anonymous`
`[native code]` | Self: 0.4% (38.7ms) | Total: 0.8% (64.9ms) | Samples: 8

**Called by:**
- `node:crypto` (3)
- `require` (3)
- `internal:streams/lazy_transform` (2)
- `internal:streams/transform` (2)
- `internal:streams/destroy` (1)
- `node:events` (1)
- `internal:validators` (1)
- `internal:streams/readable` (1)
- `internal:errors` (1)
- `get WriteStream` (1)
- `node:fs/promises` (1)
- `internal:streams/duplex` (1)
- `node:stream` (1)

**Calls:**
- `internal:streams/transform` (2)
- `internal:streams/lazy_transform` (2)
- `internal:streams/destroy` (1)
- `node:events` (1)
- `internal:validators` (1)
- `internal:streams/readable` (1)
- `internal:streams/duplex` (1)
- `(anonymous)` (1)
- `internal:errors` (1)

### `async readMeta`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:296` | Self: 0.4% (36.2ms) | Total: 74.3% (5.86s) | Samples: 3

**Called by:**
- `async readSessionSummary` (653)

**Calls:**
- `async readMeta` (649)
- `asyncFunctionDrive` (1)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:892` | Self: 0.4% (32.8ms) | Total: 41.7% (3.29s) | Samples: 1

**Calls:**
- `async readSessionSummary` (370)
- `async readSessionSummary` (1)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:45` | Self: 0.3% (30.2ms) | Total: 0.8% (68.7ms) | Samples: 2

**Called by:**
- `async readSessionSummary` (6)

**Calls:**
- `copyDataProperties` (4)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:42` | Self: 0.3% (29.9ms) | Total: 0.3% (29.9ms) | Samples: 3

**Called by:**
- `async readSessionSummary` (3)

### `writeFile`
`[native code]` | Self: 0.3% (29.5ms) | Total: 0.3% (29.5ms) | Samples: 1

**Called by:**
- `bound writeFile` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:28` | Self: 0.3% (25.8ms) | Total: 0.3% (25.8ms) | Samples: 1

**Called by:**
- `async read` (1)

### `async withReadModel`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:519` | Self: 0.3% (24.7ms) | Total: 0.4% (35.0ms) | Samples: 1

**Called by:**
- `async listRecent` (2)

**Calls:**
- `async withReadModel` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` | Self: 0.2% (20.9ms) | Total: 0.2% (20.9ms) | Samples: 3

**Called by:**
- `filter` (3)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:38` | Self: 0.2% (19.5ms) | Total: 40.2% (3.17s) | Samples: 2

**Called by:**
- `async read` (318)

**Calls:**
- `bytes` (222)
- `file` (95)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:52` | Self: 0.2% (18.6ms) | Total: 72.8% (5.75s) | Samples: 4

**Called by:**
- `async get` (644)

**Calls:**
- `async read` (642)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:69` | Self: 0.2% (17.8ms) | Total: 0.2% (17.8ms) | Samples: 2

**Called by:**
- `async read` (2)

### `filter`
`[native code]` | Self: 0.1% (14.0ms) | Total: 0.4% (34.9ms) | Samples: 1

**Called by:**
- `async listLegacy` (4)

**Calls:**
- `(anonymous)` (3)

### `/^[/\\](?![/\\])\|^[/\\]{2}(?!\.)\|^[A-Za-z]:[/\\]/`
`[native code]` | Self: 0.1% (12.9ms) | Total: 0.1% (12.9ms) | Samples: 2

**Called by:**
- `isAbsolute` (2)

### `buildSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:185` | Self: 0.1% (12.2ms) | Total: 0.1% (12.2ms) | Samples: 2

**Called by:**
- `async readSessionSummary` (2)

### `now`
`[native code]` | Self: 0.1% (10.6ms) | Total: 0.1% (10.6ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `async ISessionProjectInfo`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:787` | Self: 0.1% (10.3ms) | Total: 0.1% (10.3ms) | Samples: 1

**Called by:**
- `async ISessionProjectInfo` (1)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:75` | Self: 0.1% (8.4ms) | Total: 0.1% (8.4ms) | Samples: 1

**Called by:**
- `async read` (1)

### `lib/sinon/behavior.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.1% (8.2ms) | Total: 0.1% (8.2ms) | Samples: 1

**Called by:**
- `__require2` (1)

### `async listSessionIds`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` | Self: 0.0% (7.1ms) | Total: 0.0% (7.1ms) | Samples: 1

**Called by:**
- `async listSessionIds` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` | Self: 0.0% (6.5ms) | Total: 0.0% (6.5ms) | Samples: 1

**Called by:**
- `async collectAuthoritative` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:113` | Self: 0.0% (6.3ms) | Total: 0.0% (6.3ms) | Samples: 1

**Called by:**
- `CascadeTree` (1)

### `(unknown)`
`[native code]` | Self: 0.0% (6.3ms) | Total: 0.1% (12.6ms) | Samples: 1

**Called by:**
- `(unknown)` (1)

**Calls:**
- `(unknown)` (1)

### `toSorted`
`[native code]` | Self: 0.0% (5.6ms) | Total: 0.0% (5.6ms) | Samples: 2

**Called by:**
- `async listLegacy` (2)

### `join`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:72` | Self: 0.0% (5.1ms) | Total: 0.0% (5.1ms) | Samples: 1

**Called by:**
- `async read` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:286` | Self: 0.0% (3.2ms) | Total: 41.2% (3.25s) | Samples: 1

**Called by:**
- `async collectAuthoritative` (370)

**Calls:**
- `async readSessionSummary` (367)
- `async readSessionSummary` (2)

### `readdir`
`[native code]` | Self: 0.0% (2.9ms) | Total: 0.0% (2.9ms) | Samples: 1

**Called by:**
- `async readdir` (1)

### `StateMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js` | Self: 0.0% (2.1ms) | Total: 0.0% (2.1ms) | Samples: 1

**Called by:**
- `createMachine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.0% (1.9ms) | Total: 0.0% (1.9ms) | Samples: 1

**Called by:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:43` | Self: 0.0% (1.9ms) | Total: 0.0% (1.9ms) | Samples: 1

### `pending`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\stubs.ts` | Self: 0.0% (1.8ms) | Total: 0.0% (1.8ms) | Samples: 1

**Called by:**
- `async collectAuthoritative` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:252` | Self: 0.0% (1.7ms) | Total: 74.3% (5.86s) | Samples: 1

**Called by:**
- `async readSessionSummary` (367)

**Calls:**
- `async readMeta` (653)

### `node_modules/get-intrinsic/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `__require2` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:262` | Self: 0.0% (1.1ms) | Total: 2.0% (161.6ms) | Samples: 1

**Calls:**
- `normalizeSessionDirs` (6)
- `normalizeSessionDirs` (6)
- `normalizeSessionDirs` (3)
- `normalizeSessionDirs` (1)

### `lib/sinon/proxy-invoke.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `__require2` (1)

### `async list`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `async list` (1)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` | Self: 0.0% (959us) | Total: 0.0% (959us) | Samples: 1

**Called by:**
- `async get` (1)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` | Self: 0.0% (952us) | Total: 0.0% (952us) | Samples: 1

**Called by:**
- `async read` (1)

### `_createServiceInstance`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` | Self: 0.0% (947us) | Total: 0.0% (947us) | Samples: 1

**Called by:**
- `_createAndCacheServiceInstance` (1)

### `node_modules/set-function-length/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (926us) | Total: 0.0% (926us) | Samples: 1

**Called by:**
- `__require2` (1)

### `visit`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts` | Self: 0.0% (906us) | Total: 0.0% (906us) | Samples: 1

**Called by:**
- `topoOrder` (1)

### `registerScopedService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts` | Self: 0.0% (901us) | Total: 0.0% (901us) | Samples: 1

**Called by:**
- `(module)` (1)

### `lib/sinon/util/core/export-async-behaviors.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:608` | Self: 0.0% (870us) | Total: 0.0% (870us) | Samples: 1

**Called by:**
- `__require2` (1)

### `async list`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:65` | Self: 0.0% (858us) | Total: 0.2% (17.9ms) | Samples: 1

**Called by:**
- `async listSessionIds` (4)

**Calls:**
- `async list` (3)

### `createBehavior`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (832us) | Total: 0.0% (832us) | Samples: 1

**Called by:**
- `addBehavior` (1)

### `async listLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:755` | Self: 0.0% (0us) | Total: 0.0% (5.6ms) | Samples: 0

**Calls:**
- `toSorted` (2)

### `async listSessionIds`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:238` | Self: 0.0% (0us) | Total: 0.2% (17.9ms) | Samples: 0

**Called by:**
- `async listSessionIds` (4)

**Calls:**
- `async list` (4)

### `Promise`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `submitAll` (1)

**Calls:**
- `(anonymous)` (1)

### `internal:streams/readable`
`internal:streams/readable:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:46` | Self: 0.0% (0us) | Total: 0.0% (6.7ms) | Samples: 0

**Called by:**
- `async readSessionSummary` (1)

**Calls:**
- `copyDataProperties` (1)

### `lib/sinon/spy-formatters.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9439` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `Colorizer` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:87` | Self: 0.0% (0us) | Total: 0.1% (10.6ms) | Samples: 0

**Calls:**
- `now` (1)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` | Self: 0.0% (0us) | Total: 0.0% (5.1ms) | Samples: 0

**Called by:**
- `__require2` (5)

**Calls:**
- `__require2` (5)

### `createMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:87` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `StateMachine` (1)

### `internal:streams/destroy`
`internal:streams/destroy:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `async get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:55` | Self: 0.0% (0us) | Total: 6.5% (516.9ms) | Samples: 0

**Calls:**
- `parse` (46)
- `decode` (9)

### `lib/sinon-esm.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` | Self: 0.0% (0us) | Total: 0.1% (14.1ms) | Samples: 0

**Called by:**
- `__require2` (7)

**Calls:**
- `__require2` (7)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\log\logService.ts:170` | Self: 0.0% (0us) | Total: 0.0% (901us) | Samples: 0

**Calls:**
- `registerScopedService` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `CascadeTree`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:117` | Self: 0.0% (0us) | Total: 0.0% (6.3ms) | Samples: 0

**Called by:**
- `InstantiationService` (1)

**Calls:**
- `(anonymous)` (1)

### `async read`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:46` | Self: 0.0% (0us) | Total: 7.4% (586.4ms) | Samples: 0

**Calls:**
- `async wrapped` (47)
- `async stat` (6)
- `async wrapped` (3)

### `createApp`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:230` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `createScopedTestHost` (1)

**Calls:**
- `provideScopeServices` (1)

### `provideAll`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:320` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `provideScopeServices` (1)

**Calls:**
- `submitAll` (1)

### `Colorizer`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7400` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `lib/sinon/spy-formatters.js` (1)

**Calls:**
- `getSupportsColor` (1)

### `node_modules/util/support/types.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3683` | Self: 0.0% (0us) | Total: 0.0% (926us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `require`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (5.1ms) | Samples: 0

**Called by:**
- `bound require` (3)

**Calls:**
- `anonymous` (3)

### `(anonymous)`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `getSupportsColor` (1)

**Calls:**
- `get WriteStream` (1)

### `forEach`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `bound call` (1)

**Calls:**
- `(anonymous)` (1)

### `bound require`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (5.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `require` (3)

### `(module)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` | Self: 0.0% (0us) | Total: 0.1% (14.1ms) | Samples: 0

**Calls:**
- `__require2` (7)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 0.0% (6.0ms) | Samples: 0

**Calls:**
- `anonymous` (3)

### `lib/sinon/create-sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` | Self: 0.0% (0us) | Total: 0.0% (5.1ms) | Samples: 0

**Called by:**
- `__require2` (5)

**Calls:**
- `__require2` (5)

### `_string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodString` (1)

### `addBehavior`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:838` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `createBehavior` (1)

### `_applyTransaction`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:576` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `complete` (1)

**Calls:**
- `reverseTopoOrder` (1)

### `internal:errors`
`internal:errors:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `get`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:268` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Called by:**
- `invokeFunction` (1)

**Calls:**
- `_safeCreateAndCacheServiceInstance` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 0.0% (4.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:86` | Self: 0.0% (0us) | Total: 0.4% (35.0ms) | Samples: 0

**Calls:**
- `async listRecent` (2)

### `_pump`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:466` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `complete` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11111` | Self: 0.0% (0us) | Total: 0.0% (2.9ms) | Samples: 0

**Called by:**
- `__require2` (3)

**Calls:**
- `__require2` (3)

### `lib/sinon/mock-expectation.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10555` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/sinon/mock.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10802` | Self: 0.0% (0us) | Total: 0.0% (2.9ms) | Samples: 0

**Called by:**
- `__require2` (3)

**Calls:**
- `__require2` (3)

### `ZodString`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `_string` (1)

**Calls:**
- `init` (1)

### `bound writeFile`
`[native code]` | Self: 0.0% (0us) | Total: 0.3% (29.5ms) | Samples: 0

**Called by:**
- `async writeFile` (1)

**Calls:**
- `writeFile` (1)

### `lib/sinon/mock-expectation.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10559` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `node:stream`
`node:stream:2` | Self: 0.0% (0us) | Total: 0.2% (23.5ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `reverseTopoOrder`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts:184` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `_applyTransaction` (1)

**Calls:**
- `topoOrder` (1)

### `async listRecent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:455` | Self: 0.0% (0us) | Total: 0.4% (35.0ms) | Samples: 0

**Called by:**
- `(module)` (2)

**Calls:**
- `async withReadModel` (2)

### `async listSessionIds`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:240` | Self: 0.0% (0us) | Total: 0.3% (25.0ms) | Samples: 0

**Called by:**
- `async collectAuthoritative` (5)

**Calls:**
- `async listSessionIds` (4)
- `async listSessionIds` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\isoDateTime.ts:7` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Calls:**
- `_string` (1)

### `node_modules/call-bound/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2988` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `topoOrder`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts:178` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `reverseTopoOrder` (1)

**Calls:**
- `visit` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:49` | Self: 0.0% (0us) | Total: 0.5% (41.1ms) | Samples: 0

**Calls:**
- `async mkdir` (1)

### `get WriteStream`
`node:fs:797` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:70` | Self: 0.0% (0us) | Total: 0.0% (7.2ms) | Samples: 0

**Calls:**
- `createScopedTestHost` (2)

### `async readMeta`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:294` | Self: 0.0% (0us) | Total: 73.7% (5.82s) | Samples: 0

**Called by:**
- `async readMeta` (649)

**Calls:**
- `async get` (649)

### `invokeFunction`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:275` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `get` (1)

### `async writeFile`
`node:fs/promises:190` | Self: 0.0% (0us) | Total: 0.3% (29.5ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `bound writeFile` (1)

### `async withReadModel`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:492` | Self: 0.0% (0us) | Total: 0.1% (10.3ms) | Samples: 0

**Called by:**
- `async withReadModel` (1)

**Calls:**
- `async listLegacy` (1)

### `provideScopeServices`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:159` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `createApp` (1)

**Calls:**
- `provideAll` (1)

### `async wrapped`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 6.2% (491.0ms) | Samples: 0

**Called by:**
- `async read` (47)

**Calls:**
- `stat` (47)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:903` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Calls:**
- `pending` (1)

### `node_modules/which-typed-array/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3551` | Self: 0.0% (0us) | Total: 0.0% (926us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `node_modules/call-bind/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3524` | Self: 0.0% (0us) | Total: 0.0% (926us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:80` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Calls:**
- `invokeFunction` (1)

### `createScopedTestHost`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\test.ts:38` | Self: 0.0% (0us) | Total: 0.0% (7.2ms) | Samples: 0

**Called by:**
- `(module)` (2)

**Calls:**
- `createApp` (1)
- `createApp` (1)

### `async list`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts:56` | Self: 0.0% (0us) | Total: 0.2% (17.0ms) | Samples: 0

**Called by:**
- `async list` (3)

**Calls:**
- `async list` (2)
- `async list` (1)

### `getSupportsColor`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7391` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `Colorizer` (1)

**Calls:**
- `(anonymous)` (1)

### `async readdir`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 0.0% (2.9ms) | Samples: 0

**Called by:**
- `async list` (1)

**Calls:**
- `readdir` (1)

### `lib/sinon/stub.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10538` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `bound call` (1)

### `node:events`
`node:events:10` | Self: 0.0% (0us) | Total: 0.0% (5.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `createApp`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:224` | Self: 0.0% (0us) | Total: 0.0% (6.3ms) | Samples: 0

**Called by:**
- `createScopedTestHost` (1)

**Calls:**
- `InstantiationService` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` | Self: 0.0% (0us) | Total: 0.0% (5.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)
- `ZodString` (1)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `InstantiationService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:196` | Self: 0.0% (0us) | Total: 0.0% (6.3ms) | Samples: 0

**Called by:**
- `createApp` (1)

**Calls:**
- `CascadeTree` (1)

### `internal:validators`
`internal:validators:2` | Self: 0.0% (0us) | Total: 0.0% (5.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `decode`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts:27` | Self: 0.0% (0us) | Total: 0.9% (74.6ms) | Samples: 0

**Called by:**
- `async get` (9)

**Calls:**
- `decode` (9)

### `bound call`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `lib/sinon/stub.js` (1)

**Calls:**
- `forEach` (1)

### `async readSessionSummary`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts:272` | Self: 0.0% (0us) | Total: 0.7% (55.7ms) | Samples: 0

**Calls:**
- `buildSessionSummary` (3)
- `buildSessionSummary` (2)

### `node_modules/util/util.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4301` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `async list`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:145` | Self: 0.0% (0us) | Total: 0.2% (16.0ms) | Samples: 0

**Called by:**
- `async list` (2)

**Calls:**
- `async list` (2)

### `node:fs/promises`
`node:fs/promises:2` | Self: 0.0% (0us) | Total: 0.0% (5.0ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `internal:streams/transform`
`internal:streams/transform:2` | Self: 0.0% (0us) | Total: 0.0% (4.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `_safeCreateAndCacheServiceInstance`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:835` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Called by:**
- `get` (1)

**Calls:**
- `_createAndCacheServiceInstance` (1)

### `lib/sinon.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` | Self: 0.0% (0us) | Total: 0.1% (14.1ms) | Samples: 0

**Called by:**
- `__require2` (7)

**Calls:**
- `__require2` (7)

### `_createAndCacheServiceInstance`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:902` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Called by:**
- `_safeCreateAndCacheServiceInstance` (1)

**Calls:**
- `_createServiceInstance` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10540` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `forEach` (1)

**Calls:**
- `addBehavior` (1)

### `lib/sinon/behavior.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:645` | Self: 0.0% (0us) | Total: 0.0% (870us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:97` | Self: 0.0% (0us) | Total: 0.8% (64.3ms) | Samples: 0

**Calls:**
- `stringify` (1)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` | Self: 0.0% (0us) | Total: 0.1% (9.0ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `async listLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:750` | Self: 0.0% (0us) | Total: 0.5% (45.2ms) | Samples: 0

**Called by:**
- `async listLegacy` (1)

**Calls:**
- `filter` (4)
- `async collectAuthoritative` (1)

### `async stat`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 0.5% (41.6ms) | Samples: 0

**Called by:**
- `async read` (6)

**Calls:**
- `stat` (6)

### `normalizeSessionDirs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts:43` | Self: 0.0% (0us) | Total: 0.6% (55.0ms) | Samples: 0

**Called by:**
- `async readSessionSummary` (6)

**Calls:**
- `cloneObject` (6)

### `lib/sinon/assert.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4514` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `async ISessionProjectInfo`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:791` | Self: 0.0% (0us) | Total: 0.1% (10.3ms) | Samples: 0

**Called by:**
- `async collectAuthoritative` (1)

**Calls:**
- `async ISessionProjectInfo` (1)

### `lib/sinon/proxy.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9561` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `__require2`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` | Self: 0.0% (0us) | Total: 1.0% (86.5ms) | Samples: 0

**Called by:**
- `lib/sinon-esm.js` (7)
- `(module)` (7)
- `lib/sinon.js` (7)
- `lib/sinon/create-sandbox.js` (5)
- `lib/create-sinon-api.js` (5)
- `lib/sinon/mock.js` (3)
- `lib/sinon/sandbox.js` (3)
- `lib/sinon/mock-expectation.js` (2)
- `lib/sinon/assert.js` (2)
- `lib/create-sinon-api.js` (2)
- `node_modules/util/util.js` (2)
- `lib/sinon/sandbox.js` (2)
- `lib/sinon/stub.js` (1)
- `node_modules/is-arguments/index.js` (1)
- `lib/sinon/mock-expectation.js` (1)
- `node_modules/util/support/types.js` (1)
- `node_modules/util/support/types.js` (1)
- `node_modules/call-bind/index.js` (1)
- `node_modules/which-typed-array/index.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/call-bound/index.js` (1)
- `lib/sinon/proxy.js` (1)

**Calls:**
- `lib/sinon-esm.js` (7)
- `lib/sinon.js` (7)
- `lib/sinon/create-sandbox.js` (5)
- `lib/create-sinon-api.js` (5)
- `lib/sinon/mock.js` (3)
- `lib/sinon/sandbox.js` (3)
- `lib/sinon/mock-expectation.js` (2)
- `node_modules/util/util.js` (2)
- `lib/create-sinon-api.js` (2)
- `lib/sinon/assert.js` (2)
- `lib/sinon/sandbox.js` (2)
- `node_modules/set-function-length/index.js` (1)
- `lib/sinon/spy-formatters.js` (1)
- `lib/sinon/mock-expectation.js` (1)
- `node_modules/which-typed-array/index.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/call-bound/index.js` (1)
- `lib/sinon/stub.js` (1)
- `node_modules/is-arguments/index.js` (1)
- `node_modules/get-intrinsic/index.js` (1)
- `lib/sinon/proxy-invoke.js` (1)
- `lib/sinon/proxy.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/util/support/types.js` (1)
- `lib/sinon/util/core/export-async-behaviors.js` (1)
- `node_modules/util/support/types.js` (1)
- `node_modules/call-bind/index.js` (1)
- `lib/sinon/stub.js` (1)

### `async list`
`D:\kimi\kimi-code\packages\core\src\store\backend\node.ts:140` | Self: 0.0% (0us) | Total: 0.2% (16.0ms) | Samples: 0

**Called by:**
- `async list` (2)

**Calls:**
- `async readdir` (1)
- `normalize` (1)

### `node_modules/is-arguments/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3012` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11109` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `submitAll`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:271` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `provideAll` (1)

**Calls:**
- `Promise` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:33` | Self: 0.0% (0us) | Total: 1.1% (94.5ms) | Samples: 0

**Called by:**
- `async read` (14)

**Calls:**
- `isAbsolute` (14)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:887` | Self: 0.0% (0us) | Total: 0.3% (25.0ms) | Samples: 0

**Calls:**
- `async listSessionIds` (5)

### `async listLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:772` | Self: 0.0% (0us) | Total: 0.1% (10.3ms) | Samples: 0

**Called by:**
- `async withReadModel` (1)

**Calls:**
- `async listLegacy` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:35` | Self: 0.0% (0us) | Total: 6.5% (513.8ms) | Samples: 0

**Called by:**
- `async read` (67)

**Calls:**
- `normalizeString` (39)
- `normalizeString` (28)

### `node_modules/util/support/types.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3681` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` | Self: 0.0% (0us) | Total: 0.0% (957us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:50` | Self: 0.0% (0us) | Total: 0.3% (29.5ms) | Samples: 0

**Calls:**
- `async writeFile` (1)

### `async collectAuthoritative`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts:910` | Self: 0.0% (0us) | Total: 0.1% (10.3ms) | Samples: 0

**Called by:**
- `async listLegacy` (1)

**Calls:**
- `async collectAuthoritative` (1)

### `complete`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:502` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `_pump` (1)

**Calls:**
- `_applyTransaction` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:292` | Self: 0.0% (0us) | Total: 0.0% (2.1ms) | Samples: 0

**Calls:**
- `createMachine` (1)

### `normalize`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs:31` | Self: 0.0% (0us) | Total: 13.8% (1.09s) | Samples: 0

**Called by:**
- `async read` (145)
- `async list` (1)

**Calls:**
- `normalizeWindowsPath` (146)

### `lib/sinon/stub.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10365` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts:52` | Self: 0.0% (0us) | Total: 0.4% (34.0ms) | Samples: 0

**Calls:**
- `stringify` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:275` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `Promise` (1)

**Calls:**
- `_pump` (1)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 58.2% | 4.59s | `[native code]` |
| 30.9% | 2.44s | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 2.1% | 169.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexService.ts` |
| 2.1% | 168.9ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\sessionIndex\sessionIndexSource.ts` |
| 1.7% | 137.7ms | `D:\kimi\kimi-code\packages\core\src\store\backend\node.ts` |
| 1.2% | 99.1ms | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\sessionIndexList.bench.ts` |
| 1.2% | 94.9ms | `node:fs/promises` |
| 1.1% | 94.4ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\atomicDocumentStore.ts` |
| 0.7% | 60.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\workspaceContext\workspaceRoots.ts` |
| 0.1% | 13.1ms | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 6.3ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.0% | 2.1ms | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js` |
| 0.0% | 1.9ms | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.8ms | `D:\kimi\kimi-code\packages\agent-core-v2\test\app\sessionIndex\stubs.ts` |
| 0.0% | 947us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` |
| 0.0% | 906us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\dependencyGraph.ts` |
| 0.0% | 901us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts` |
| 0.0% | 858us | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\fileStorageService.ts` |
