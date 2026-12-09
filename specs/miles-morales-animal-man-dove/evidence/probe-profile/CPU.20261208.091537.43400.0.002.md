# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 5.42s | 743 | 1.0ms | 76 |

**Top 10:** `mergeTwoUserMessages` 95.8%, `isBlankText` 1.0%, `map` 0.3%, `(module)` 0.3%, `pairBlocks` 0.2%, `pairBlocks` 0.2%, `sliceLayout` 0.2%, `projectLegacy` 0.2%, `markForeignBetween` 0.2%, `(anonymous)` 0.2%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 95.8% | 5.19s | 95.8% | 5.19s | `mergeTwoUserMessages` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:116` |
| 1.0% | 59.3ms | 1.0% | 59.3ms | `isBlankText` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:105` |
| 0.3% | 17.0ms | 0.5% | 31.8ms | `map` | `[native code]` |
| 0.3% | 16.4ms | 0.3% | 16.4ms | `(module)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1` |
| 0.2% | 15.9ms | 0.2% | 15.9ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:177` |
| 0.2% | 15.6ms | 0.5% | 30.8ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:175` |
| 0.2% | 15.6ms | 0.2% | 15.6ms | `sliceLayout` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.2% | 15.3ms | 97.4% | 5.28s | `projectLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:82` |
| 0.2% | 15.2ms | 0.2% | 15.2ms | `markForeignBetween` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.2% | 13.9ms | 0.2% | 14.8ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:136` |
| 0.2% | 11.5ms | 0.2% | 11.5ms | `mergeTwoUserMessages` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:117` |
| 0.2% | 10.9ms | 1.2% | 67.6ms | `anonymous` | `[native code]` |
| 0.2% | 10.8ms | 0.2% | 10.8ms | `roots` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\graph.ts` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:196` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `projectLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:41` |
| 0.0% | 913us | 0.0% | 913us | `call` | `[native code]` |
| 0.0% | 854us | 0.0% | 854us | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:255` |
| 0.0% | 853us | 0.0% | 853us | `cloneObject` | `[native code]` |
| 0.0% | 843us | 0.0% | 843us | `join` | `[native code]` |
| 0.0% | 840us | 0.0% | 840us | `typeDetect` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 832us | 0.2% | 11.7ms | `__require2` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 99.2% | 5.38s | 0.0% | 0us | `describe` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:7` |
| 97.4% | 5.28s | 0.2% | 15.3ms | `projectLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:82` |
| 97.4% | 5.28s | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:242` |
| 97.1% | 5.27s | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:246` |
| 97.1% | 5.27s | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:243` |
| 96.0% | 5.21s | 0.0% | 0us | `emit` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:68` |
| 95.8% | 5.19s | 95.8% | 5.19s | `mergeTwoUserMessages` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:116` |
| 88.6% | 4.80s | 0.0% | 0us | `bench` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:23` |
| 10.6% | 576.5ms | 0.0% | 0us | `bench` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:21` |
| 1.7% | 95.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:225` |
| 1.2% | 67.6ms | 0.2% | 10.9ms | `anonymous` | `[native code]` |
| 1.1% | 64.4ms | 0.0% | 0us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:60` |
| 1.1% | 64.4ms | 0.0% | 0us | `projectWithTrace` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:109` |
| 1.0% | 59.3ms | 1.0% | 59.3ms | `isBlankText` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:105` |
| 1.0% | 59.3ms | 0.0% | 0us | `some` | `[native code]` |
| 1.0% | 59.3ms | 0.0% | 0us | `emit` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:54` |
| 0.8% | 48.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:233` |
| 0.8% | 48.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:236` |
| 0.8% | 47.9ms | 0.0% | 0us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:67` |
| 0.8% | 46.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:226` |
| 0.8% | 46.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:229` |
| 0.5% | 31.8ms | 0.3% | 17.0ms | `map` | `[native code]` |
| 0.5% | 31.8ms | 0.0% | 0us | `emit` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:73` |
| 0.5% | 30.8ms | 0.2% | 15.6ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:175` |
| 0.5% | 29.0ms | 0.0% | 0us | `projectLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:84` |
| 0.3% | 17.0ms | 0.0% | 0us | `stripContextMetadata` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:137` |
| 0.3% | 16.4ms | 0.3% | 16.4ms | `(module)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1` |
| 0.2% | 15.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:253` |
| 0.2% | 15.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:250` |
| 0.2% | 15.9ms | 0.2% | 15.9ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:177` |
| 0.2% | 15.6ms | 0.2% | 15.6ms | `sliceLayout` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.2% | 15.6ms | 0.0% | 0us | `project` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:66` |
| 0.2% | 15.2ms | 0.2% | 15.2ms | `markForeignBetween` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.2% | 14.8ms | 0.0% | 0us | `stripContextMetadata` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:136` |
| 0.2% | 14.8ms | 0.2% | 13.9ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:136` |
| 0.2% | 11.7ms | 0.0% | 832us | `__require2` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` |
| 0.2% | 11.5ms | 0.2% | 11.5ms | `mergeTwoUserMessages` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:117` |
| 0.2% | 10.9ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 0.2% | 10.9ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 0.2% | 10.9ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 0.2% | 10.9ms | 0.0% | 0us | `internal:streams/readable` | `internal:streams/readable:2` |
| 0.2% | 10.9ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:2` |
| 0.2% | 10.8ms | 0.2% | 10.8ms | `roots` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\graph.ts` |
| 0.2% | 10.8ms | 0.0% | 0us | `_createAndCacheServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:890` |
| 0.2% | 10.8ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:200` |
| 0.2% | 10.8ms | 0.0% | 0us | `_safeCreateAndCacheServiceInstance` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:835` |
| 0.1% | 10.0ms | 0.0% | 0us | `internal:streams/add-abort-signal` | `internal:streams/add-abort-signal:2` |
| 0.0% | 1.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` |
| 0.0% | 1.6ms | 0.0% | 0us | `lib/sinon.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` |
| 0.0% | 1.6ms | 0.0% | 0us | `lib/sinon-esm.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `pairBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:196` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `projectLegacy` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:41` |
| 0.0% | 913us | 0.0% | 913us | `call` | `[native code]` |
| 0.0% | 913us | 0.0% | 0us | `internal:streams/destroy` | `internal:streams/destroy:2` |
| 0.0% | 913us | 0.0% | 0us | `internal:errors` | `internal:errors:2` |
| 0.0% | 913us | 0.0% | 0us | `makeSafe` | `internal:primordials:35` |
| 0.0% | 913us | 0.0% | 0us | `bound call` | `[native code]` |
| 0.0% | 913us | 0.0% | 0us | `internal:primordials` | `internal:primordials:83` |
| 0.0% | 871us | 0.0% | 0us | `node:crypto` | `node:crypto:64` |
| 0.0% | 854us | 0.0% | 854us | `flattenBlocks` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:255` |
| 0.0% | 853us | 0.0% | 853us | `cloneObject` | `[native code]` |
| 0.0% | 843us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:259` |
| 0.0% | 843us | 0.0% | 843us | `join` | `[native code]` |
| 0.0% | 843us | 0.0% | 0us | `reportBenchResults` | `D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:30` |
| 0.0% | 840us | 0.0% | 0us | `lib/sinon/create-sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` |
| 0.0% | 840us | 0.0% | 0us | `node_modules/@sinonjs/samsam/lib/samsam.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2051` |
| 0.0% | 840us | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` |
| 0.0% | 840us | 0.0% | 0us | `typeOf` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:407` |
| 0.0% | 840us | 0.0% | 840us | `typeDetect` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.0% | 840us | 0.0% | 0us | `lib/sinon/sandbox.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11106` |
| 0.0% | 840us | 0.0% | 0us | `node_modules/@sinonjs/samsam/lib/create-matcher.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1664` |
| 0.0% | 840us | 0.0% | 0us | `createMatcher` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1637` |
| 0.0% | 840us | 0.0% | 0us | `node_modules/@sinonjs/samsam/lib/match.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1928` |
| 0.0% | 832us | 0.0% | 0us | `lib/create-sinon-api.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` |
| 0.0% | 832us | 0.0% | 0us | `lib/sinon/util/core/next-tick.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:593` |
| 0.0% | 832us | 0.0% | 0us | `lib/sinon/behavior.js` | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:644` |

## Function Details

### `mergeTwoUserMessages`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:116` | Self: 95.8% (5.19s) | Total: 95.8% (5.19s) | Samples: 715

**Called by:**
- `emit` (715)

### `isBlankText`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:105` | Self: 1.0% (59.3ms) | Total: 1.0% (59.3ms) | Samples: 6

**Called by:**
- `some` (6)

### `map`
`[native code]` | Self: 0.3% (17.0ms) | Total: 0.5% (31.8ms) | Samples: 2

**Called by:**
- `stripContextMetadata` (2)
- `stripContextMetadata` (2)

**Calls:**
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1` | Self: 0.3% (16.4ms) | Total: 0.3% (16.4ms) | Samples: 1

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:177` | Self: 0.2% (15.9ms) | Total: 0.2% (15.9ms) | Samples: 2

**Called by:**
- `project` (2)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:175` | Self: 0.2% (15.6ms) | Total: 0.5% (30.8ms) | Samples: 1

**Called by:**
- `project` (2)

**Calls:**
- `markForeignBetween` (1)

### `sliceLayout`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` | Self: 0.2% (15.6ms) | Total: 0.2% (15.6ms) | Samples: 1

**Called by:**
- `project` (1)

### `projectLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:82` | Self: 0.2% (15.3ms) | Total: 97.4% (5.28s) | Samples: 1

**Called by:**
- `(anonymous)` (722)
- `(anonymous)` (2)

**Calls:**
- `emit` (716)
- `emit` (5)
- `emit` (2)

### `markForeignBetween`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` | Self: 0.2% (15.2ms) | Total: 0.2% (15.2ms) | Samples: 1

**Called by:**
- `pairBlocks` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:136` | Self: 0.2% (13.9ms) | Total: 0.2% (14.8ms) | Samples: 1

**Called by:**
- `map` (2)

**Calls:**
- `cloneObject` (1)

### `mergeTwoUserMessages`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:117` | Self: 0.2% (11.5ms) | Total: 0.2% (11.5ms) | Samples: 1

**Called by:**
- `emit` (1)

### `anonymous`
`[native code]` | Self: 0.2% (10.9ms) | Total: 1.2% (67.6ms) | Samples: 2

**Called by:**
- `node:crypto` (2)
- `internal:streams/readable` (2)
- `internal:streams/duplex` (2)
- `internal:streams/transform` (2)
- `internal:streams/lazy_transform` (2)
- `internal:streams/destroy` (1)
- `node:crypto` (1)
- `internal:streams/add-abort-signal` (1)
- `internal:errors` (1)

**Calls:**
- `internal:streams/readable` (2)
- `internal:streams/duplex` (2)
- `internal:streams/transform` (2)
- `internal:streams/lazy_transform` (2)
- `internal:streams/destroy` (1)
- `internal:streams/add-abort-signal` (1)
- `internal:errors` (1)
- `internal:primordials` (1)

### `roots`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\graph.ts` | Self: 0.2% (10.8ms) | Total: 0.2% (10.8ms) | Samples: 1

**Called by:**
- `_createAndCacheServiceInstance` (1)

### `pairBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:196` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `project` (1)

### `projectLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:41` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `call`
`[native code]` | Self: 0.0% (913us) | Total: 0.0% (913us) | Samples: 1

**Called by:**
- `bound call` (1)

### `flattenBlocks`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:255` | Self: 0.0% (854us) | Total: 0.0% (854us) | Samples: 1

**Called by:**
- `projectWithTrace` (1)

### `cloneObject`
`[native code]` | Self: 0.0% (853us) | Total: 0.0% (853us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `join`
`[native code]` | Self: 0.0% (843us) | Total: 0.0% (843us) | Samples: 1

**Called by:**
- `reportBenchResults` (1)

### `typeDetect`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` | Self: 0.0% (840us) | Total: 0.0% (840us) | Samples: 1

**Called by:**
- `typeOf` (1)

### `__require2`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11` | Self: 0.0% (832us) | Total: 0.2% (11.7ms) | Samples: 1

**Called by:**
- `lib/sinon-esm.js` (2)
- `(module)` (2)
- `lib/sinon.js` (2)
- `lib/sinon/util/core/next-tick.js` (1)
- `node_modules/@sinonjs/samsam/lib/samsam.js` (1)
- `lib/sinon/create-sandbox.js` (1)
- `lib/sinon/behavior.js` (1)
- `lib/create-sinon-api.js` (1)
- `lib/create-sinon-api.js` (1)
- `node_modules/@sinonjs/samsam/lib/match.js` (1)
- `lib/sinon/sandbox.js` (1)

**Calls:**
- `lib/sinon-esm.js` (2)
- `lib/sinon.js` (2)
- `lib/sinon/util/core/next-tick.js` (1)
- `node_modules/@sinonjs/samsam/lib/create-matcher.js` (1)
- `node_modules/@sinonjs/samsam/lib/samsam.js` (1)
- `lib/sinon/create-sandbox.js` (1)
- `lib/sinon/behavior.js` (1)
- `lib/create-sinon-api.js` (1)
- `lib/create-sinon-api.js` (1)
- `node_modules/@sinonjs/samsam/lib/match.js` (1)
- `lib/sinon/sandbox.js` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:250` | Self: 0.0% (0us) | Total: 0.2% (15.9ms) | Samples: 0

**Called by:**
- `describe` (2)

**Calls:**
- `bench` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:236` | Self: 0.0% (0us) | Total: 0.8% (48.4ms) | Samples: 0

**Called by:**
- `bench` (4)
- `bench` (1)

**Calls:**
- `project` (5)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:67` | Self: 0.0% (0us) | Total: 0.8% (47.9ms) | Samples: 0

**Called by:**
- `projectWithTrace` (5)

**Calls:**
- `pairBlocks` (2)
- `pairBlocks` (2)
- `pairBlocks` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:226` | Self: 0.0% (0us) | Total: 0.8% (46.9ms) | Samples: 0

**Called by:**
- `describe` (6)

**Calls:**
- `bench` (3)
- `bench` (3)

### `_safeCreateAndCacheServiceInstance`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:835` | Self: 0.0% (0us) | Total: 0.2% (10.8ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_createAndCacheServiceInstance` (1)

### `_createAndCacheServiceInstance`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiationService.ts:890` | Self: 0.0% (0us) | Total: 0.2% (10.8ms) | Samples: 0

**Called by:**
- `_safeCreateAndCacheServiceInstance` (1)

**Calls:**
- `roots` (1)

### `lib/sinon.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11751` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11684` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `stripContextMetadata`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:137` | Self: 0.0% (0us) | Total: 0.3% (17.0ms) | Samples: 0

**Called by:**
- `emit` (2)

**Calls:**
- `map` (2)

### `projectWithTrace`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:109` | Self: 0.0% (0us) | Total: 1.1% (64.4ms) | Samples: 0

**Called by:**
- `project` (7)

**Calls:**
- `project` (5)
- `project` (1)
- `flattenBlocks` (1)

### `describe`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:7` | Self: 0.0% (0us) | Total: 99.2% (5.38s) | Samples: 0

**Called by:**
- `(module)` (724)
- `(module)` (11)

**Calls:**
- `(anonymous)` (722)
- `(anonymous)` (6)
- `(anonymous)` (5)
- `(anonymous)` (2)

### `node_modules/@sinonjs/samsam/lib/samsam.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:2051` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 0.2% (10.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:200` | Self: 0.0% (0us) | Total: 0.2% (10.8ms) | Samples: 0

**Calls:**
- `_safeCreateAndCacheServiceInstance` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:243` | Self: 0.0% (0us) | Total: 97.1% (5.27s) | Samples: 0

**Called by:**
- `describe` (722)

**Calls:**
- `bench` (649)
- `bench` (73)

### `emit`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:68` | Self: 0.0% (0us) | Total: 96.0% (5.21s) | Samples: 0

**Called by:**
- `projectLegacy` (716)

**Calls:**
- `mergeTwoUserMessages` (715)
- `mergeTwoUserMessages` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:253` | Self: 0.0% (0us) | Total: 0.2% (15.9ms) | Samples: 0

**Called by:**
- `bench` (2)

**Calls:**
- `project` (2)

### `bench`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:21` | Self: 0.0% (0us) | Total: 10.6% (576.5ms) | Samples: 0

**Called by:**
- `(anonymous)` (73)
- `(anonymous)` (3)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (73)
- `(anonymous)` (3)
- `(anonymous)` (1)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\contextProjectorService.ts:60` | Self: 0.0% (0us) | Total: 1.1% (64.4ms) | Samples: 0

**Called by:**
- `(anonymous)` (5)
- `(anonymous)` (2)

**Calls:**
- `projectWithTrace` (7)

### `node:crypto`
`node:crypto:64` | Self: 0.0% (0us) | Total: 0.0% (871us) | Samples: 0

**Calls:**
- `anonymous` (1)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 0.2% (10.9ms) | Samples: 0

**Calls:**
- `anonymous` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11764` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Calls:**
- `__require2` (2)

### `internal:streams/readable`
`internal:streams/readable:2` | Self: 0.0% (0us) | Total: 0.2% (10.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `lib/sinon/create-sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11543` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `makeSafe`
`internal:primordials:35` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `internal:primordials` (1)

**Calls:**
- `bound call` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:229` | Self: 0.0% (0us) | Total: 0.8% (46.9ms) | Samples: 0

**Called by:**
- `bench` (3)
- `bench` (3)

**Calls:**
- `projectLegacy` (3)
- `projectLegacy` (2)
- `projectLegacy` (1)

### `node_modules/@sinonjs/samsam/lib/create-matcher.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1664` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `createMatcher` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:225` | Self: 0.0% (0us) | Total: 1.7% (95.3ms) | Samples: 0

**Calls:**
- `describe` (11)

### `internal:errors`
`internal:errors:2` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `bound call`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `makeSafe` (1)

**Calls:**
- `call` (1)

### `internal:primordials`
`internal:primordials:83` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `makeSafe` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:259` | Self: 0.0% (0us) | Total: 0.0% (843us) | Samples: 0

**Calls:**
- `reportBenchResults` (1)

### `projectLegacy`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:84` | Self: 0.0% (0us) | Total: 0.5% (29.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `emit` (2)
- `emit` (1)

### `internal:streams/transform`
`internal:streams/transform:2` | Self: 0.0% (0us) | Total: 0.2% (10.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `emit`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:54` | Self: 0.0% (0us) | Total: 1.0% (59.3ms) | Samples: 0

**Called by:**
- `projectLegacy` (5)
- `projectLegacy` (1)

**Calls:**
- `some` (6)

### `lib/create-sinon-api.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11685` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `node_modules/@sinonjs/samsam/lib/match.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1928` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `typeOf`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:407` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `createMatcher` (1)

**Calls:**
- `typeDetect` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 0.2% (10.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `lib/sinon/util/core/next-tick.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:593` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `internal:streams/destroy`
`internal:streams/destroy:2` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `stripContextMetadata`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:136` | Self: 0.0% (0us) | Total: 0.2% (14.8ms) | Samples: 0

**Called by:**
- `emit` (2)

**Calls:**
- `map` (2)

### `lib/sinon-esm.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11760` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `__require2` (2)

**Calls:**
- `__require2` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:233` | Self: 0.0% (0us) | Total: 0.8% (48.4ms) | Samples: 0

**Called by:**
- `describe` (5)

**Calls:**
- `bench` (4)
- `bench` (1)

### `emit`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:73` | Self: 0.0% (0us) | Total: 0.5% (31.8ms) | Samples: 0

**Called by:**
- `projectLegacy` (2)
- `projectLegacy` (2)

**Calls:**
- `stripContextMetadata` (2)
- `stripContextMetadata` (2)

### `internal:streams/add-abort-signal`
`internal:streams/add-abort-signal:2` | Self: 0.0% (0us) | Total: 0.1% (10.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `project`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts:66` | Self: 0.0% (0us) | Total: 0.2% (15.6ms) | Samples: 0

**Called by:**
- `projectWithTrace` (1)

**Calls:**
- `sliceLayout` (1)

### `lib/sinon/sandbox.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:11106` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `bench`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:23` | Self: 0.0% (0us) | Total: 88.6% (4.80s) | Samples: 0

**Called by:**
- `(anonymous)` (649)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (649)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:242` | Self: 0.0% (0us) | Total: 97.4% (5.28s) | Samples: 0

**Calls:**
- `describe` (724)

### `some`
`[native code]` | Self: 0.0% (0us) | Total: 1.0% (59.3ms) | Samples: 0

**Called by:**
- `emit` (6)

**Calls:**
- `isBlankText` (6)

### `lib/sinon/behavior.js`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:644` | Self: 0.0% (0us) | Total: 0.0% (832us) | Samples: 0

**Called by:**
- `__require2` (1)

**Calls:**
- `__require2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts:246` | Self: 0.0% (0us) | Total: 97.1% (5.27s) | Samples: 0

**Called by:**
- `bench` (649)
- `bench` (73)

**Calls:**
- `projectLegacy` (722)

### `createMatcher`
`D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js:1637` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Called by:**
- `node_modules/@sinonjs/samsam/lib/create-matcher.js` (1)

**Calls:**
- `typeOf` (1)

### `reportBenchResults`
`D:\kimi\kimi-code\packages\agent-core-v2\test\_support\bench.ts:30` | Self: 0.0% (0us) | Total: 0.0% (843us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `join` (1)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 97.7% | 5.30s | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\contextProjector\contextProjector.bench.ts` |
| 1.1% | 64.4ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextProjector\projection.ts` |
| 0.5% | 30.5ms | `[native code]` |
| 0.3% | 18.1ms | `D:\kimi\kimi-code\node_modules\sinon\pkg\sinon-esm.js` |
| 0.2% | 10.8ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\graph.ts` |
