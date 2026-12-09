# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 173.4ms | 112 | 1.0ms | 146 |

**Top 10:** `isEmptyOutputText` 14.0%, `(anonymous)` 11.2%, `flushMerge` 9.6%, `(anonymous)` 7.3%, `isBlankText` 4.5%, `flattenBlocks` 4.1%, `markForeignBetween` 4.1%, `toWireMessage` 4.0%, `cleanContent` 2.9%, `pairBlocks` 2.4%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 14.0% | 24.2ms | 14.0% | 24.2ms | `isEmptyOutputText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:81` |
| 11.2% | 19.5ms | 11.2% | 19.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 9.6% | 16.6ms | 9.6% | 16.6ms | `flushMerge` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:221` |
| 7.3% | 12.7ms | 9.0% | 15.6ms | `(anonymous)` | `[native code]` |
| 4.5% | 7.8ms | 4.5% | 7.8ms | `isBlankText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:443` |
| 4.1% | 7.2ms | 4.1% | 7.2ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:255` |
| 4.1% | 7.1ms | 4.1% | 7.1ms | `markForeignBetween` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:143` |
| 4.0% | 7.0ms | 4.0% | 7.0ms | `toWireMessage` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:459` |
| 2.9% | 5.0ms | 2.9% | 5.0ms | `cleanContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:411` |
| 2.4% | 4.2ms | 6.6% | 11.4ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:175` |
| 2.3% | 4.0ms | 2.3% | 4.0ms | `defineProperty` | `[native code]` |
| 2.1% | 3.7ms | 2.1% | 3.7ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:177` |
| 2.0% | 3.5ms | 2.0% | 3.5ms | `sliceLayout` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 2.0% | 3.4ms | 3.8% | 6.7ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:269` |
| 1.6% | 2.9ms | 39.8% | 69.0ms | `anonymous` | `[native code]` |
| 1.6% | 2.9ms | 1.6% | 2.9ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:196` |
| 1.6% | 2.7ms | 2.1% | 3.7ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:185` |
| 1.4% | 2.4ms | 1.4% | 2.4ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:188` |
| 1.3% | 2.2ms | 1.3% | 2.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:181` |
| 1.1% | 2.0ms | 24.0% | 41.7ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:160` |
| 1.1% | 1.9ms | 15.1% | 26.2ms | `renderStatus` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:60` |
| 1.1% | 1.9ms | 1.1% | 1.9ms | `projectedContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 1.1% | 1.9ms | 1.1% | 1.9ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:251` |
| 1.0% | 1.8ms | 1.7% | 3.0ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:250` |
| 0.9% | 1.6ms | 0.9% | 1.6ms | `node_modules/is-regex/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.7% | 1.2ms | 16.8% | 29.2ms | `projectedContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:367` |
| 0.7% | 1.2ms | 0.7% | 1.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.6% | 1.2ms | 0.6% | 1.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:159` |
| 0.6% | 1.1ms | 0.6% | 1.1ms | `flushMerge` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:227` |
| 0.6% | 1.1ms | 0.6% | 1.1ms | `enableMapSet` | `D:\kimi\kimi-code\node_modules\immer\dist\immer.mjs:1206` |
| 0.6% | 1.1ms | 0.6% | 1.1ms | `cleanContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:383` |
| 0.6% | 1.0ms | 0.6% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.5% | 1.0ms | 0.5% | 1.0ms | `_root` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` |
| 0.5% | 1.0ms | 0.5% | 1.0ms | `@lazy` | `[native code]` |
| 0.5% | 991us | 0.5% | 991us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts` |
| 0.5% | 975us | 0.5% | 975us | `get` | `[native code]` |
| 0.5% | 951us | 0.5% | 951us | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:213` |
| 0.5% | 944us | 0.5% | 944us | `makeExchangeHistory` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:158` |
| 0.5% | 936us | 0.5% | 936us | `_waitForAbort` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.5% | 923us | 0.5% | 923us | `storeServiceDependency` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:61` |
| 0.5% | 914us | 16.1% | 28.0ms | `renderToolResultForModel` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:32` |
| 0.5% | 906us | 0.5% | 906us | `set` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\state\stateRegistry.ts:91` |
| 0.5% | 897us | 0.5% | 897us | `node_modules/@sinonjs/samsam/lib/create-matcher.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.5% | 893us | 0.5% | 893us | `error` | `D:\kimi\kimi-code\node_modules\zod\v4\locales\en.js` |
| 0.5% | 884us | 0.5% | 884us | `renderStatus` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts` |
| 0.4% | 847us | 0.4% | 847us | `Sandbox` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.4% | 845us | 0.4% | 845us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 100.0% | 211.6ms | 0.0% | 0us | `__require2` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` |
| 70.3% | 122.0ms | 0.0% | 0us | `describe` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:7` |
| 69.8% | 121.1ms | 0.0% | 0us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:60` |
| 69.3% | 120.2ms | 0.0% | 0us | `projectWithTrace` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:109` |
| 58.0% | 100.7ms | 0.0% | 0us | `bench` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:23` |
| 50.8% | 88.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:228` |
| 50.8% | 88.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:241` |
| 50.8% | 88.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:238` |
| 44.0% | 76.4ms | 0.0% | 0us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:67` |
| 39.8% | 69.0ms | 1.6% | 2.9ms | `anonymous` | `[native code]` |
| 24.0% | 41.7ms | 1.1% | 2.0ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:160` |
| 16.8% | 29.2ms | 0.7% | 1.2ms | `projectedContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:367` |
| 16.1% | 28.0ms | 0.5% | 914us | `renderToolResultForModel` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:32` |
| 16.0% | 27.7ms | 0.0% | 0us | `lib/sinon-esm.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` |
| 16.0% | 27.7ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` |
| 15.5% | 26.9ms | 0.0% | 0us | `lib/sinon.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` |
| 15.1% | 26.2ms | 1.1% | 1.9ms | `renderStatus` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:60` |
| 14.0% | 24.2ms | 14.0% | 24.2ms | `isEmptyOutputText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:81` |
| 13.3% | 23.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:247` |
| 13.3% | 23.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:257` |
| 13.3% | 23.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:260` |
| 12.2% | 21.2ms | 0.0% | 0us | `bench` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:21` |
| 11.2% | 19.5ms | 11.2% | 19.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 10.6% | 18.3ms | 0.0% | 0us | `node_modules/@sinonjs/commons/lib/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:439` |
| 10.6% | 18.3ms | 0.0% | 0us | `node_modules/type-detect/type-detect.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:286` |
| 10.6% | 18.3ms | 0.0% | 0us | `node_modules/@sinonjs/commons/lib/type-of.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:405` |
| 10.6% | 18.3ms | 0.0% | 0us | `lib/sinon/behavior.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:642` |
| 10.6% | 18.3ms | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` |
| 9.6% | 16.6ms | 0.0% | 0us | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:273` |
| 9.6% | 16.6ms | 9.6% | 16.6ms | `flushMerge` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:221` |
| 9.0% | 15.6ms | 7.3% | 12.7ms | `(anonymous)` | `[native code]` |
| 8.5% | 14.7ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 8.5% | 14.7ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 8.5% | 14.7ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:2` |
| 8.5% | 14.7ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 7.3% | 12.7ms | 0.0% | 0us | `internal:streams/legacy` | `internal:streams/legacy:6` |
| 6.6% | 11.4ms | 2.4% | 4.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:175` |
| 6.1% | 10.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:219` |
| 6.1% | 10.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:222` |
| 6.1% | 10.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:209` |
| 4.9% | 8.5ms | 0.0% | 0us | `lib/sinon/create-sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` |
| 4.9% | 8.5ms | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` |
| 4.5% | 7.8ms | 0.0% | 0us | `cleanContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:384` |
| 4.5% | 7.8ms | 4.5% | 7.8ms | `isBlankText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:443` |
| 4.1% | 7.2ms | 4.1% | 7.2ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:255` |
| 4.1% | 7.1ms | 4.1% | 7.1ms | `markForeignBetween` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:143` |
| 4.0% | 7.0ms | 4.0% | 7.0ms | `toWireMessage` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:459` |
| 3.8% | 6.7ms | 2.0% | 3.4ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:269` |
| 3.4% | 6.0ms | 0.0% | 0us | `lib/sinon/mock.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10802` |
| 3.4% | 6.0ms | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11111` |
| 3.4% | 6.0ms | 0.0% | 0us | `lib/sinon/mock-expectation.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10559` |
| 3.1% | 5.5ms | 0.0% | 0us | `projectedContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:374` |
| 3.1% | 5.5ms | 0.0% | 0us | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:167` |
| 2.9% | 5.0ms | 2.9% | 5.0ms | `cleanContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:411` |
| 2.3% | 4.0ms | 2.3% | 4.0ms | `defineProperty` | `[native code]` |
| 2.1% | 3.7ms | 0.0% | 0us | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:257` |
| 2.1% | 3.7ms | 1.6% | 2.7ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:185` |
| 2.1% | 3.7ms | 2.1% | 3.7ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:177` |
| 2.0% | 3.5ms | 2.0% | 3.5ms | `sliceLayout` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 2.0% | 3.5ms | 0.0% | 0us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:66` |
| 1.7% | 3.0ms | 1.0% | 1.8ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:250` |
| 1.6% | 2.9ms | 0.0% | 0us | `Colorizer` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7400` |
| 1.6% | 2.9ms | 0.0% | 0us | `lib/sinon/proxy.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9561` |
| 1.6% | 2.9ms | 0.0% | 0us | `getSupportsColor` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7391` |
| 1.6% | 2.9ms | 0.0% | 0us | `lib/sinon/spy-formatters.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9439` |
| 1.6% | 2.9ms | 0.0% | 0us | `lib/sinon/stub.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10365` |
| 1.6% | 2.9ms | 1.6% | 2.9ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:196` |
| 1.4% | 2.4ms | 1.4% | 2.4ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:188` |
| 1.3% | 2.2ms | 1.3% | 2.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:181` |
| 1.1% | 2.0ms | 0.0% | 0us | `internal:errors` | `internal:errors:2` |
| 1.1% | 2.0ms | 0.0% | 0us | `makeSafe` | `internal:primordials:53` |
| 1.1% | 2.0ms | 0.0% | 0us | `internal:primordials` | `internal:primordials:83` |
| 1.1% | 2.0ms | 0.0% | 0us | `internal:streams/readable` | `internal:streams/readable:2` |
| 1.1% | 2.0ms | 0.0% | 0us | `copyProps` | `internal:primordials:27` |
| 1.1% | 2.0ms | 0.0% | 0us | `internal:streams/destroy` | `internal:streams/destroy:2` |
| 1.1% | 1.9ms | 0.0% | 0us | `lib/sinon/stub.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10364` |
| 1.1% | 1.9ms | 0.0% | 0us | `extendCommon` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:506` |
| 1.1% | 1.9ms | 0.0% | 0us | `copyValue` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:546` |
| 1.1% | 1.9ms | 0.0% | 0us | `lib/sinon/default-behaviors.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7355` |
| 1.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:200` |
| 1.1% | 1.9ms | 1.1% | 1.9ms | `projectedContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 1.1% | 1.9ms | 0.0% | 0us | `get WriteStream` | `node:fs:797` |
| 1.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:203` |
| 1.1% | 1.9ms | 1.1% | 1.9ms | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:251` |
| 0.9% | 1.6ms | 0.0% | 0us | `lib/sinon/assert.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4514` |
| 0.9% | 1.6ms | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11109` |
| 0.9% | 1.6ms | 0.0% | 0us | `node_modules/util/support/types.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3682` |
| 0.9% | 1.6ms | 0.0% | 0us | `node_modules/util/util.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4301` |
| 0.9% | 1.6ms | 0.9% | 1.6ms | `node_modules/is-regex/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.9% | 1.6ms | 0.0% | 0us | `node_modules/safe-regex-test/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3108` |
| 0.9% | 1.6ms | 0.0% | 0us | `node_modules/is-generator-function/index.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3140` |
| 0.7% | 1.2ms | 0.7% | 1.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.6% | 1.2ms | 0.6% | 1.2ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:159` |
| 0.6% | 1.1ms | 0.6% | 1.1ms | `flushMerge` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:227` |
| 0.6% | 1.1ms | 0.0% | 0us | `bound call` | `[native code]` |
| 0.6% | 1.1ms | 0.0% | 0us | `forEach` | `[native code]` |
| 0.6% | 1.1ms | 0.0% | 0us | `lib/sinon/stub.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10538` |
| 0.6% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\state\state.ts:11` |
| 0.6% | 1.1ms | 0.6% | 1.1ms | `enableMapSet` | `D:\kimi\kimi-code\node_modules\immer\dist\immer.mjs:1206` |
| 0.6% | 1.1ms | 0.6% | 1.1ms | `cleanContent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:383` |
| 0.6% | 1.0ms | 0.0% | 0us | `_number` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` |
| 0.6% | 1.0ms | 0.0% | 0us | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 0.6% | 1.0ms | 0.0% | 0us | `ZodNumber` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.6% | 1.0ms | 0.6% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.6% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\file\fileService.ts:14` |
| 0.5% | 1.0ms | 0.5% | 1.0ms | `_root` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` |
| 0.5% | 1.0ms | 0.0% | 0us | `_getOrCreateServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:812` |
| 0.5% | 1.0ms | 0.0% | 0us | `node:crypto` | `node:crypto:39` |
| 0.5% | 1.0ms | 0.5% | 1.0ms | `@lazy` | `[native code]` |
| 0.5% | 991us | 0.0% | 0us | `from` | `[native code]` |
| 0.5% | 991us | 0.5% | 991us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts` |
| 0.5% | 991us | 0.0% | 0us | `makeExchangeHistory` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:152` |
| 0.5% | 979us | 0.0% | 0us | `internal:fs/streams` | `internal:fs/streams:2` |
| 0.5% | 975us | 0.5% | 975us | `get` | `[native code]` |
| 0.5% | 951us | 0.5% | 951us | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:213` |
| 0.5% | 944us | 0.5% | 944us | `makeExchangeHistory` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:158` |
| 0.5% | 936us | 0.0% | 0us | `submit` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:261` |
| 0.5% | 936us | 0.0% | 0us | `createProjector` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:191` |
| 0.5% | 936us | 0.0% | 0us | `_transact` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:516` |
| 0.5% | 936us | 0.0% | 0us | `set` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\testInstantiationService.ts:54` |
| 0.5% | 936us | 0.5% | 936us | `_waitForAbort` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.5% | 936us | 0.0% | 0us | `_pump` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:466` |
| 0.5% | 936us | 0.0% | 0us | `provide` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:288` |
| 0.5% | 936us | 0.0% | 0us | `Promise` | `[native code]` |
| 0.5% | 936us | 0.0% | 0us | `_provideCore` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:402` |
| 0.5% | 936us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:263` |
| 0.5% | 923us | 0.0% | 0us | `serviceDecorator` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:92` |
| 0.5% | 923us | 0.5% | 923us | `storeServiceDependency` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:61` |
| 0.5% | 923us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:37` |
| 0.5% | 923us | 0.0% | 0us | `ie` | `bun:wrap:1` |
| 0.5% | 906us | 0.0% | 0us | `reportProjectionRepairs` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:119` |
| 0.5% | 906us | 0.0% | 0us | `set lastRepairSignature` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:53` |
| 0.5% | 906us | 0.0% | 0us | `projectWithTrace` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:110` |
| 0.5% | 906us | 0.5% | 906us | `set` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\state\stateRegistry.ts:91` |
| 0.5% | 897us | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11106` |
| 0.5% | 897us | 0.5% | 897us | `node_modules/@sinonjs/samsam/lib/create-matcher.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.5% | 897us | 0.0% | 0us | `node_modules/@sinonjs/samsam/lib/match.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1928` |
| 0.5% | 897us | 0.0% | 0us | `node_modules/@sinonjs/samsam/lib/samsam.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2051` |
| 0.5% | 893us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\external.js:10` |
| 0.5% | 893us | 0.0% | 0us | `en_default` | `D:\kimi\kimi-code\node_modules\zod\v4\locales\en.js:107` |
| 0.5% | 893us | 0.5% | 893us | `error` | `D:\kimi\kimi-code\node_modules\zod\v4\locales\en.js` |
| 0.5% | 884us | 0.5% | 884us | `renderStatus` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts` |
| 0.4% | 847us | 0.0% | 0us | `lib/sinon.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11752` |
| 0.4% | 847us | 0.4% | 847us | `Sandbox` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.4% | 847us | 0.0% | 0us | `createApi` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11701` |
| 0.4% | 845us | 0.4% | 845us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts` |

## Function Details

### `isEmptyOutputText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:81` | Self: 14.0% (24.2ms) | Total: 14.0% (24.2ms) | Samples: 19

**Called by:**
- `renderStatus` (19)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 11.2% (19.5ms) | Total: 11.2% (19.5ms) | Samples: 2

**Called by:**
- `forEach` (1)
- `node_modules/type-detect/type-detect.js` (1)

### `flushMerge`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:221` | Self: 9.6% (16.6ms) | Total: 9.6% (16.6ms) | Samples: 13

**Called by:**
- `flattenBlocks` (13)

### `(anonymous)`
`[native code]` | Self: 7.3% (12.7ms) | Total: 9.0% (15.6ms) | Samples: 1

**Called by:**
- `getSupportsColor` (3)
- `internal:streams/legacy` (1)

**Calls:**
- `get WriteStream` (2)
- `anonymous` (1)

### `isBlankText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:443` | Self: 4.5% (7.8ms) | Total: 4.5% (7.8ms) | Samples: 6

**Called by:**
- `cleanContent` (6)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:255` | Self: 4.1% (7.2ms) | Total: 4.1% (7.2ms) | Samples: 6

**Called by:**
- `projectWithTrace` (6)

### `markForeignBetween`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:143` | Self: 4.1% (7.1ms) | Total: 4.1% (7.1ms) | Samples: 5

**Called by:**
- `pairBlocks` (5)

### `toWireMessage`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:459` | Self: 4.0% (7.0ms) | Total: 4.0% (7.0ms) | Samples: 6

**Called by:**
- `flattenBlocks` (3)
- `flattenBlocks` (3)

### `cleanContent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:411` | Self: 2.9% (5.0ms) | Total: 2.9% (5.0ms) | Samples: 4

**Called by:**
- `pairBlocks` (4)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:175` | Self: 2.4% (4.2ms) | Total: 6.6% (11.4ms) | Samples: 3

**Called by:**
- `project` (8)

**Calls:**
- `markForeignBetween` (5)

### `defineProperty`
`[native code]` | Self: 2.3% (4.0ms) | Total: 2.3% (4.0ms) | Samples: 2

**Called by:**
- `copyProps` (1)
- `copyValue` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:177` | Self: 2.1% (3.7ms) | Total: 2.1% (3.7ms) | Samples: 3

**Called by:**
- `project` (3)

### `sliceLayout`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` | Self: 2.0% (3.5ms) | Total: 2.0% (3.5ms) | Samples: 2

**Called by:**
- `project` (2)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:269` | Self: 2.0% (3.4ms) | Total: 3.8% (6.7ms) | Samples: 2

**Called by:**
- `projectWithTrace` (5)

**Calls:**
- `toWireMessage` (3)

### `anonymous`
`[native code]` | Self: 1.6% (2.9ms) | Total: 39.8% (69.0ms) | Samples: 3

**Called by:**
- `get WriteStream` (2)
- `node:crypto` (2)
- `internal:streams/duplex` (2)
- `internal:streams/transform` (2)
- `internal:streams/lazy_transform` (2)
- `internal:streams/destroy` (1)
- `internal:fs/streams` (1)
- `internal:streams/readable` (1)
- `(anonymous)` (1)
- `internal:errors` (1)

**Calls:**
- `internal:streams/duplex` (2)
- `internal:streams/transform` (2)
- `internal:streams/lazy_transform` (2)
- `internal:fs/streams` (1)
- `internal:streams/destroy` (1)
- `internal:streams/readable` (1)
- `internal:streams/legacy` (1)
- `internal:errors` (1)
- `internal:primordials` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:196` | Self: 1.6% (2.9ms) | Total: 1.6% (2.9ms) | Samples: 3

**Called by:**
- `project` (3)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:185` | Self: 1.6% (2.7ms) | Total: 2.1% (3.7ms) | Samples: 2

**Called by:**
- `project` (3)

**Calls:**
- `get` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:188` | Self: 1.4% (2.4ms) | Total: 1.4% (2.4ms) | Samples: 1

**Called by:**
- `project` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:181` | Self: 1.3% (2.2ms) | Total: 1.3% (2.2ms) | Samples: 1

**Called by:**
- `project` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:160` | Self: 1.1% (2.0ms) | Total: 24.0% (41.7ms) | Samples: 1

**Called by:**
- `project` (32)

**Calls:**
- `projectedContent` (23)
- `cleanContent` (4)
- `cleanContent` (2)
- `cleanContent` (1)
- `projectedContent` (1)

### `renderStatus`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:60` | Self: 1.1% (1.9ms) | Total: 15.1% (26.2ms) | Samples: 1

**Called by:**
- `renderToolResultForModel` (20)

**Calls:**
- `isEmptyOutputText` (19)

### `projectedContent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` | Self: 1.1% (1.9ms) | Total: 1.1% (1.9ms) | Samples: 1

**Called by:**
- `pairBlocks` (1)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:251` | Self: 1.1% (1.9ms) | Total: 1.1% (1.9ms) | Samples: 1

**Called by:**
- `projectWithTrace` (1)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:250` | Self: 1.0% (1.8ms) | Total: 1.7% (3.0ms) | Samples: 1

**Called by:**
- `projectWithTrace` (2)

**Calls:**
- `flushMerge` (1)

### `node_modules/is-regex/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.9% (1.6ms) | Total: 0.9% (1.6ms) | Samples: 1

**Called by:**
- `__require2` (1)

### `projectedContent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:367` | Self: 0.7% (1.2ms) | Total: 16.8% (29.2ms) | Samples: 1

**Called by:**
- `pairBlocks` (23)

**Calls:**
- `renderToolResultForModel` (22)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` | Self: 0.7% (1.2ms) | Total: 0.7% (1.2ms) | Samples: 1

**Called by:**
- `project` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:159` | Self: 0.6% (1.2ms) | Total: 0.6% (1.2ms) | Samples: 1

**Called by:**
- `project` (1)

### `flushMerge`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:227` | Self: 0.6% (1.1ms) | Total: 0.6% (1.1ms) | Samples: 1

**Called by:**
- `flattenBlocks` (1)

### `enableMapSet`
`D:\kimi\kimi-code\node_modules\immer\dist\immer.mjs:1206` | Self: 0.6% (1.1ms) | Total: 0.6% (1.1ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `cleanContent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:383` | Self: 0.6% (1.1ms) | Total: 0.6% (1.1ms) | Samples: 1

**Called by:**
- `pairBlocks` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.6% (1.0ms) | Total: 0.6% (1.0ms) | Samples: 1

**Called by:**
- `init` (1)

### `_root`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` | Self: 0.5% (1.0ms) | Total: 0.5% (1.0ms) | Samples: 1

**Called by:**
- `_getOrCreateServiceInstance` (1)

### `@lazy`
`[native code]` | Self: 0.5% (1.0ms) | Total: 0.5% (1.0ms) | Samples: 1

**Called by:**
- `node:crypto` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts` | Self: 0.5% (991us) | Total: 0.5% (991us) | Samples: 1

**Called by:**
- `from` (1)

### `get`
`[native code]` | Self: 0.5% (975us) | Total: 0.5% (975us) | Samples: 1

**Called by:**
- `pairBlocks` (1)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:213` | Self: 0.5% (951us) | Total: 0.5% (951us) | Samples: 1

**Called by:**
- `projectWithTrace` (1)

### `makeExchangeHistory`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:158` | Self: 0.5% (944us) | Total: 0.5% (944us) | Samples: 1

**Called by:**
- `(module)` (1)

### `_waitForAbort`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` | Self: 0.5% (936us) | Total: 0.5% (936us) | Samples: 1

**Called by:**
- `_transact` (1)

### `storeServiceDependency`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:61` | Self: 0.5% (923us) | Total: 0.5% (923us) | Samples: 1

**Called by:**
- `serviceDecorator` (1)

### `renderToolResultForModel`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts:32` | Self: 0.5% (914us) | Total: 16.1% (28.0ms) | Samples: 1

**Called by:**
- `projectedContent` (22)

**Calls:**
- `renderStatus` (20)
- `renderStatus` (1)

### `set`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\state\stateRegistry.ts:91` | Self: 0.5% (906us) | Total: 0.5% (906us) | Samples: 1

**Called by:**
- `set lastRepairSignature` (1)

### `node_modules/@sinonjs/samsam/lib/create-matcher.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.5% (897us) | Total: 0.5% (897us) | Samples: 1

**Called by:**
- `__require2` (1)

### `error`
`D:\kimi\kimi-code\node_modules\zod\v4\locales\en.js` | Self: 0.5% (893us) | Total: 0.5% (893us) | Samples: 1

**Called by:**
- `en_default` (1)

### `renderStatus`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts` | Self: 0.5% (884us) | Total: 0.5% (884us) | Samples: 1

**Called by:**
- `renderToolResultForModel` (1)

### `Sandbox`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.4% (847us) | Total: 0.4% (847us) | Samples: 1

**Called by:**
- `createApi` (1)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts` | Self: 0.4% (845us) | Total: 0.4% (845us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `node_modules/is-generator-function/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3140` | Self: 0.0% (0us) | Total: 0.9% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `Promise`
`[native code]` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `submit` (1)

**Calls:**
- `(anonymous)` (1)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:257` | Self: 0.0% (0us) | Total: 2.1% (3.7ms) | Samples: 0

**Called by:**
- `projectWithTrace` (3)

**Calls:**
- `toWireMessage` (3)

### `from`
`[native code]` | Self: 0.0% (0us) | Total: 0.5% (991us) | Samples: 0

**Called by:**
- `makeExchangeHistory` (1)

**Calls:**
- `(anonymous)` (1)

### `internal:streams/readable`
`internal:streams/readable:2` | Self: 0.0% (0us) | Total: 1.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `node_modules/safe-regex-test/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3108` | Self: 0.0% (0us) | Total: 0.9% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:203` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Calls:**
- `makeExchangeHistory` (1)
- `makeExchangeHistory` (1)

### `projectedContent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:374` | Self: 0.0% (0us) | Total: 3.1% (5.5ms) | Samples: 0

**Called by:**
- `pairBlocks` (4)

**Calls:**
- `cleanContent` (4)

### `lib/sinon/spy-formatters.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9439` | Self: 0.0% (0us) | Total: 1.6% (2.9ms) | Samples: 0

**Called by:**
- `__require2` (3)

**Calls:**
- `Colorizer` (3)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` | Self: 0.0% (0us) | Total: 4.9% (8.5ms) | Samples: 0

**Called by:**
- `__require2` (7)

**Calls:**
- `__require2` (7)

### `node_modules/@sinonjs/samsam/lib/match.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1928` | Self: 0.0% (0us) | Total: 0.5% (897us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `en_default`
`D:\kimi\kimi-code\node_modules\zod\v4\locales\en.js:107` | Self: 0.0% (0us) | Total: 0.5% (893us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `error` (1)

### `internal:streams/destroy`
`internal:streams/destroy:2` | Self: 0.0% (0us) | Total: 1.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `node_modules/@sinonjs/commons/lib/index.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:439` | Self: 0.0% (0us) | Total: 10.6% (18.3ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `lib/sinon-esm.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` | Self: 0.0% (0us) | Total: 16.0% (27.7ms) | Samples: 0

**Called by:**
- `__require2` (9)

**Calls:**
- `__require2` (9)

### `lib/sinon/default-behaviors.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7355` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `extendCommon` (1)

### `_provideCore`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:402` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `provide` (1)

**Calls:**
- `submit` (1)

### `bench`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:23` | Self: 0.0% (0us) | Total: 58.0% (100.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (55)
- `(anonymous)` (15)
- `(anonymous)` (6)

**Calls:**
- `(anonymous)` (55)
- `(anonymous)` (15)
- `(anonymous)` (6)

### `cleanContent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:384` | Self: 0.0% (0us) | Total: 4.5% (7.8ms) | Samples: 0

**Called by:**
- `projectedContent` (4)
- `pairBlocks` (2)

**Calls:**
- `isBlankText` (6)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:219` | Self: 0.0% (0us) | Total: 6.1% (10.6ms) | Samples: 0

**Called by:**
- `describe` (8)

**Calls:**
- `bench` (6)
- `bench` (2)

### `Colorizer`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7400` | Self: 0.0% (0us) | Total: 1.6% (2.9ms) | Samples: 0

**Called by:**
- `lib/sinon/spy-formatters.js` (3)

**Calls:**
- `getSupportsColor` (3)

### `set`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\testInstantiationService.ts:54` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `createProjector` (1)

**Calls:**
- `provide` (1)

### `ZodNumber`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.6% (1.0ms) | Samples: 0

**Called by:**
- `_number` (1)

**Calls:**
- `init` (1)

### `internal:fs/streams`
`internal:fs/streams:2` | Self: 0.0% (0us) | Total: 0.5% (979us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `forEach`
`[native code]` | Self: 0.0% (0us) | Total: 0.6% (1.1ms) | Samples: 0

**Called by:**
- `bound call` (1)

**Calls:**
- `(anonymous)` (1)

### `lib/sinon/behavior.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:642` | Self: 0.0% (0us) | Total: 10.6% (18.3ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `node_modules/type-detect/type-detect.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:286` | Self: 0.0% (0us) | Total: 10.6% (18.3ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` | Self: 0.0% (0us) | Total: 16.0% (27.7ms) | Samples: 0

**Calls:**
- `__require2` (9)

### `submit`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:261` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `_provideCore` (1)

**Calls:**
- `Promise` (1)

### `lib/sinon/create-sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` | Self: 0.0% (0us) | Total: 4.9% (8.5ms) | Samples: 0

**Called by:**
- `__require2` (7)

**Calls:**
- `__require2` (7)

### `_number`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` | Self: 0.0% (0us) | Total: 0.6% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodNumber` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:228` | Self: 0.0% (0us) | Total: 50.8% (88.2ms) | Samples: 0

**Calls:**
- `describe` (67)

### `provide`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:288` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `set` (1)

**Calls:**
- `_provideCore` (1)

### `internal:errors`
`internal:errors:2` | Self: 0.0% (0us) | Total: 1.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `_pump`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:466` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `_transact` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 8.5% (14.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `node_modules/@sinonjs/commons/lib/type-of.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:405` | Self: 0.0% (0us) | Total: 10.6% (18.3ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `set lastRepairSignature`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:53` | Self: 0.0% (0us) | Total: 0.5% (906us) | Samples: 0

**Called by:**
- `reportProjectionRepairs` (1)

**Calls:**
- `set` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11111` | Self: 0.0% (0us) | Total: 3.4% (6.0ms) | Samples: 0

**Called by:**
- `__require2` (5)

**Calls:**
- `__require2` (5)

### `projectWithTrace`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:110` | Self: 0.0% (0us) | Total: 0.5% (906us) | Samples: 0

**Called by:**
- `project` (1)

**Calls:**
- `reportProjectionRepairs` (1)

### `lib/sinon/mock-expectation.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10559` | Self: 0.0% (0us) | Total: 3.4% (6.0ms) | Samples: 0

**Called by:**
- `__require2` (5)

**Calls:**
- `__require2` (5)

### `lib/sinon/mock.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10802` | Self: 0.0% (0us) | Total: 3.4% (6.0ms) | Samples: 0

**Called by:**
- `__require2` (5)

**Calls:**
- `__require2` (5)

### `get WriteStream`
`node:fs:797` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `anonymous` (2)

### `lib/sinon/stub.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10364` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:260` | Self: 0.0% (0us) | Total: 13.3% (23.1ms) | Samples: 0

**Called by:**
- `bench` (15)
- `bench` (2)

**Calls:**
- `project` (17)

### `makeSafe`
`internal:primordials:53` | Self: 0.0% (0us) | Total: 1.1% (2.0ms) | Samples: 0

**Called by:**
- `internal:primordials` (1)

**Calls:**
- `copyProps` (1)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:67` | Self: 0.0% (0us) | Total: 44.0% (76.4ms) | Samples: 0

**Called by:**
- `projectWithTrace` (57)

**Calls:**
- `pairBlocks` (32)
- `pairBlocks` (8)
- `pairBlocks` (4)
- `pairBlocks` (3)
- `pairBlocks` (3)
- `pairBlocks` (3)
- `pairBlocks` (1)
- `pairBlocks` (1)
- `pairBlocks` (1)
- `pairBlocks` (1)

### `bench`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:21` | Self: 0.0% (0us) | Total: 12.2% (21.2ms) | Samples: 0

**Called by:**
- `(anonymous)` (12)
- `(anonymous)` (2)
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (12)
- `(anonymous)` (2)
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\state\state.ts:11` | Self: 0.0% (0us) | Total: 0.6% (1.1ms) | Samples: 0

**Calls:**
- `enableMapSet` (1)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:66` | Self: 0.0% (0us) | Total: 2.0% (3.5ms) | Samples: 0

**Called by:**
- `projectWithTrace` (2)

**Calls:**
- `sliceLayout` (2)

### `serviceDecorator`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:92` | Self: 0.0% (0us) | Total: 0.5% (923us) | Samples: 0

**Called by:**
- `ie` (1)

**Calls:**
- `storeServiceDependency` (1)

### `copyValue`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:546` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Called by:**
- `extendCommon` (1)

**Calls:**
- `defineProperty` (1)

### `lib/sinon/stub.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10538` | Self: 0.0% (0us) | Total: 0.6% (1.1ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `bound call` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:209` | Self: 0.0% (0us) | Total: 6.1% (10.6ms) | Samples: 0

**Calls:**
- `describe` (8)

### `lib/sinon.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` | Self: 0.0% (0us) | Total: 15.5% (26.9ms) | Samples: 0

**Called by:**
- `__require2` (8)

**Calls:**
- `__require2` (8)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:37` | Self: 0.0% (0us) | Total: 0.5% (923us) | Samples: 0

**Calls:**
- `ie` (1)

### `createProjector`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:191` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `set` (1)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` | Self: 0.0% (0us) | Total: 10.6% (18.3ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\file\fileService.ts:14` | Self: 0.0% (0us) | Total: 0.6% (1.0ms) | Samples: 0

**Calls:**
- `_number` (1)

### `lib/sinon/assert.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4514` | Self: 0.0% (0us) | Total: 0.9% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:263` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `Promise` (1)

**Calls:**
- `_pump` (1)

### `createApi`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11701` | Self: 0.0% (0us) | Total: 0.4% (847us) | Samples: 0

**Called by:**
- `lib/sinon.js` (1)

**Calls:**
- `Sandbox` (1)

### `extendCommon`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:506` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Called by:**
- `lib/sinon/default-behaviors.js` (1)

**Calls:**
- `copyValue` (1)

### `lib/sinon.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11752` | Self: 0.0% (0us) | Total: 0.4% (847us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `createApi` (1)

### `reportProjectionRepairs`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:119` | Self: 0.0% (0us) | Total: 0.5% (906us) | Samples: 0

**Called by:**
- `projectWithTrace` (1)

**Calls:**
- `set lastRepairSignature` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 8.5% (14.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:241` | Self: 0.0% (0us) | Total: 50.8% (88.2ms) | Samples: 0

**Called by:**
- `bench` (55)
- `bench` (12)

**Calls:**
- `project` (66)
- `project` (1)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 8.5% (14.7ms) | Samples: 0

**Calls:**
- `anonymous` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:200` | Self: 0.0% (0us) | Total: 1.1% (1.9ms) | Samples: 0

**Calls:**
- `createProjector` (1)
- `_getOrCreateServiceInstance` (1)

### `lib/sinon/proxy.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:9561` | Self: 0.0% (0us) | Total: 1.6% (2.9ms) | Samples: 0

**Called by:**
- `__require2` (3)

**Calls:**
- `__require2` (3)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11109` | Self: 0.0% (0us) | Total: 0.9% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `node:crypto`
`node:crypto:39` | Self: 0.0% (0us) | Total: 0.5% (1.0ms) | Samples: 0

**Calls:**
- `@lazy` (1)

### `projectWithTrace`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:109` | Self: 0.0% (0us) | Total: 69.3% (120.2ms) | Samples: 0

**Called by:**
- `project` (90)

**Calls:**
- `project` (57)
- `flattenBlocks` (13)
- `flattenBlocks` (6)
- `flattenBlocks` (5)
- `flattenBlocks` (3)
- `project` (2)
- `flattenBlocks` (2)
- `flattenBlocks` (1)
- `flattenBlocks` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` | Self: 0.0% (0us) | Total: 0.6% (1.0ms) | Samples: 0

**Called by:**
- `ZodNumber` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:238` | Self: 0.0% (0us) | Total: 50.8% (88.2ms) | Samples: 0

**Called by:**
- `describe` (67)

**Calls:**
- `bench` (55)
- `bench` (12)

### `copyProps`
`internal:primordials:27` | Self: 0.0% (0us) | Total: 1.1% (2.0ms) | Samples: 0

**Called by:**
- `makeSafe` (1)

**Calls:**
- `defineProperty` (1)

### `node_modules/@sinonjs/samsam/lib/samsam.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2051` | Self: 0.0% (0us) | Total: 0.5% (897us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `bound call`
`[native code]` | Self: 0.0% (0us) | Total: 0.6% (1.1ms) | Samples: 0

**Called by:**
- `lib/sinon/stub.js` (1)

**Calls:**
- `forEach` (1)

### `internal:primordials`
`internal:primordials:83` | Self: 0.0% (0us) | Total: 1.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `makeSafe` (1)

### `node_modules/util/util.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:4301` | Self: 0.0% (0us) | Total: 0.9% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `describe`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:7` | Self: 0.0% (0us) | Total: 70.3% (122.0ms) | Samples: 0

**Called by:**
- `(module)` (67)
- `(module)` (17)
- `(module)` (8)

**Calls:**
- `(anonymous)` (67)
- `(anonymous)` (17)
- `(anonymous)` (8)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:167` | Self: 0.0% (0us) | Total: 3.1% (5.5ms) | Samples: 0

**Called by:**
- `project` (4)

**Calls:**
- `projectedContent` (4)

### `internal:streams/transform`
`internal:streams/transform:2` | Self: 0.0% (0us) | Total: 8.5% (14.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `_transact`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts:516` | Self: 0.0% (0us) | Total: 0.5% (936us) | Samples: 0

**Called by:**
- `_pump` (1)

**Calls:**
- `_waitForAbort` (1)

### `internal:streams/legacy`
`internal:streams/legacy:6` | Self: 0.0% (0us) | Total: 7.3% (12.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:257` | Self: 0.0% (0us) | Total: 13.3% (23.1ms) | Samples: 0

**Called by:**
- `describe` (17)

**Calls:**
- `bench` (15)
- `bench` (2)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:273` | Self: 0.0% (0us) | Total: 9.6% (16.6ms) | Samples: 0

**Called by:**
- `projectWithTrace` (13)

**Calls:**
- `flushMerge` (13)

### `__require2`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` | Self: 0.0% (0us) | Total: 100.0% (211.6ms) | Samples: 0

**Called by:**
- `(module)` (9)
- `lib/sinon-esm.js` (9)
- `lib/sinon.js` (8)
- `lib/sinon/create-sandbox.js` (7)
- `lib/create-sinon-api.js` (7)
- `lib/sinon/mock.js` (5)
- `lib/sinon/mock-expectation.js` (5)
- `lib/sinon/sandbox.js` (5)
- `lib/sinon/proxy.js` (3)
- `lib/sinon/stub.js` (3)
- `node_modules/is-generator-function/index.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/safe-regex-test/index.js` (1)
- `node_modules/@sinonjs/commons/lib/type-of.js` (1)
- `node_modules/util/util.js` (1)
- `lib/sinon/stub.js` (1)
- `node_modules/@sinonjs/samsam/lib/match.js` (1)
- `node_modules/@sinonjs/commons/lib/index.js` (1)
- `lib/create-sinon-api.js` (1)
- `lib/sinon/sandbox.js` (1)
- `lib/sinon/assert.js` (1)
- `lib/sinon/sandbox.js` (1)
- `node_modules/util/support/types.js` (1)
- `node_modules/@sinonjs/samsam/lib/samsam.js` (1)

**Calls:**
- `lib/sinon-esm.js` (9)
- `lib/sinon.js` (8)
- `lib/sinon/create-sandbox.js` (7)
- `lib/create-sinon-api.js` (7)
- `lib/sinon/mock.js` (5)
- `lib/sinon/mock-expectation.js` (5)
- `lib/sinon/sandbox.js` (5)
- `lib/sinon/spy-formatters.js` (3)
- `lib/sinon/proxy.js` (3)
- `lib/sinon/stub.js` (3)
- `node_modules/is-generator-function/index.js` (1)
- `lib/sinon/behavior.js` (1)
- `node_modules/type-detect/type-detect.js` (1)
- `node_modules/safe-regex-test/index.js` (1)
- `node_modules/@sinonjs/commons/lib/type-of.js` (1)
- `node_modules/util/util.js` (1)
- `node_modules/is-regex/index.js` (1)
- `lib/sinon/stub.js` (1)
- `node_modules/@sinonjs/samsam/lib/match.js` (1)
- `lib/sinon/stub.js` (1)
- `node_modules/@sinonjs/commons/lib/index.js` (1)
- `lib/sinon/default-behaviors.js` (1)
- `lib/create-sinon-api.js` (1)
- `lib/sinon/sandbox.js` (1)
- `node_modules/@sinonjs/samsam/lib/create-matcher.js` (1)
- `lib/sinon/sandbox.js` (1)
- `lib/sinon/assert.js` (1)
- `lib/sinon.js` (1)
- `node_modules/util/support/types.js` (1)
- `node_modules/@sinonjs/samsam/lib/samsam.js` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11106` | Self: 0.0% (0us) | Total: 0.5% (897us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `ie`
`bun:wrap:1` | Self: 0.0% (0us) | Total: 0.5% (923us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `serviceDecorator` (1)

### `node_modules/util/support/types.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:3682` | Self: 0.0% (0us) | Total: 0.9% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\external.js:10` | Self: 0.0% (0us) | Total: 0.5% (893us) | Samples: 0

**Calls:**
- `en_default` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:222` | Self: 0.0% (0us) | Total: 6.1% (10.6ms) | Samples: 0

**Called by:**
- `bench` (6)
- `bench` (2)

**Calls:**
- `project` (8)

### `_getOrCreateServiceInstance`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:812` | Self: 0.0% (0us) | Total: 0.5% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_root` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:247` | Self: 0.0% (0us) | Total: 13.3% (23.1ms) | Samples: 0

**Calls:**
- `describe` (17)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:60` | Self: 0.0% (0us) | Total: 69.8% (121.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (66)
- `(anonymous)` (17)
- `(anonymous)` (8)

**Calls:**
- `projectWithTrace` (90)
- `projectWithTrace` (1)

### `lib/sinon/stub.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:10365` | Self: 0.0% (0us) | Total: 1.6% (2.9ms) | Samples: 0

**Called by:**
- `__require2` (3)

**Calls:**
- `__require2` (3)

### `makeExchangeHistory`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:152` | Self: 0.0% (0us) | Total: 0.5% (991us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `from` (1)

### `getSupportsColor`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:7391` | Self: 0.0% (0us) | Total: 1.6% (2.9ms) | Samples: 0

**Called by:**
- `Colorizer` (3)

**Calls:**
- `(anonymous)` (3)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 52.5% | 91.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 16.1% | 28.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\toolResultRender.ts` |
| 13.2% | 22.8ms | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 12.4% | 21.6ms | `[native code]` |
| 1.1% | 1.9ms | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts` |
| 0.6% | 1.1ms | `D:\kimi\kimi-code\node_modules\immer\dist\immer.mjs` |
| 0.6% | 1.0ms | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.5% | 1.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts` |
| 0.5% | 936us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\cascadeEngine.ts` |
| 0.5% | 923us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` |
| 0.5% | 906us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\state\stateRegistry.ts` |
| 0.5% | 893us | `D:\kimi\kimi-code\node_modules\zod\v4\locales\en.js` |
| 0.4% | 845us | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts` |
