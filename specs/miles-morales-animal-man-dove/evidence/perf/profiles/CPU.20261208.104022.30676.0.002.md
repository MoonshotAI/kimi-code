# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 112.9ms | 91 | 1.0ms | 63 |

**Top 10:** `map` 9.9%, `matchWireTurnInputRecords` 7.5%, `stringify` 7.2%, `(module)` 7.0%, `push` 5.8%, `appendLoopEvent` 5.3%, `anonymous` 4.1%, `matchWireTurnInputRecords` 3.4%, `buildAppendTarget` 3.1%, `buildAppendTarget` 2.8%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 9.9% | 11.2ms | 31.0% | 35.0ms | `map` | `[native code]` |
| 7.5% | 8.5ms | 8.3% | 9.4ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:75` |
| 7.2% | 8.1ms | 7.2% | 8.1ms | `stringify` | `[native code]` |
| 7.0% | 8.0ms | 7.0% | 8.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:20` |
| 5.8% | 6.6ms | 7.9% | 8.9ms | `push` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:322` |
| 5.3% | 6.0ms | 5.3% | 6.0ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:400` |
| 4.1% | 4.6ms | 16.3% | 18.4ms | `anonymous` | `[native code]` |
| 3.4% | 3.9ms | 3.4% | 3.9ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:100` |
| 3.1% | 3.5ms | 3.1% | 3.5ms | `buildAppendTarget` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:213` |
| 2.8% | 3.2ms | 2.8% | 3.2ms | `buildAppendTarget` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:208` |
| 2.7% | 3.0ms | 2.7% | 3.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:15` |
| 2.6% | 2.9ms | 22.2% | 25.1ms | `apply` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:237` |
| 2.4% | 2.7ms | 2.4% | 2.7ms | `apply` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:227` |
| 2.1% | 2.4ms | 2.1% | 2.4ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:397` |
| 2.0% | 2.3ms | 2.0% | 2.3ms | `cloneObject` | `[native code]` |
| 1.9% | 2.2ms | 1.9% | 2.2ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts` |
| 1.9% | 2.2ms | 1.9% | 2.2ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:96` |
| 1.8% | 2.1ms | 1.8% | 2.1ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:113` |
| 1.7% | 2.0ms | 1.7% | 2.0ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:106` |
| 1.7% | 2.0ms | 1.7% | 2.0ms | `get` | `[native code]` |
| 1.7% | 1.9ms | 1.7% | 1.9ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:38` |
| 1.7% | 1.9ms | 1.7% | 1.9ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:401` |
| 1.5% | 1.8ms | 1.5% | 1.8ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:407` |
| 1.5% | 1.7ms | 1.5% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:79` |
| 1.5% | 1.7ms | 2.3% | 2.6ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:98` |
| 1.5% | 1.6ms | 1.5% | 1.6ms | `reduce` | `[native code]` |
| 1.4% | 1.6ms | 29.6% | 33.4ms | `foldWireRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:111` |
| 1.0% | 1.1ms | 1.0% | 1.1ms | `delete` | `[native code]` |
| 1.0% | 1.1ms | 1.0% | 1.1ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:33` |
| 0.9% | 1.0ms | 0.9% | 1.0ms | `selectCandidate` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:168` |
| 0.9% | 1.0ms | 0.9% | 1.0ms | `wireTurnInputOriginKind` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:296` |
| 0.9% | 1.0ms | 0.9% | 1.0ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:118` |
| 0.8% | 1.0ms | 0.8% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:14` |
| 0.8% | 1.0ms | 8.8% | 9.9ms | `pushHistoryEntry` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:341` |
| 0.8% | 991us | 1.9% | 2.1ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:406` |
| 0.8% | 985us | 0.8% | 985us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:25` |
| 0.8% | 960us | 0.8% | 960us | `pushHistoryEntry` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:337` |
| 0.7% | 902us | 0.7% | 902us | `push` | `[native code]` |
| 0.7% | 849us | 0.7% | 849us | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:408` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 83.2% | 94.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:45` |
| 38.4% | 43.4ms | 0.0% | 0us | `foldWireRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:99` |
| 31.0% | 35.0ms | 9.9% | 11.2ms | `map` | `[native code]` |
| 29.6% | 33.4ms | 1.4% | 1.6ms | `foldWireRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:111` |
| 22.2% | 25.1ms | 2.6% | 2.9ms | `apply` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:237` |
| 16.3% | 18.4ms | 4.1% | 4.6ms | `anonymous` | `[native code]` |
| 15.7% | 17.8ms | 0.0% | 0us | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:79` |
| 9.3% | 10.5ms | 0.0% | 0us | `foldWireRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:110` |
| 8.8% | 9.9ms | 0.8% | 1.0ms | `pushHistoryEntry` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:341` |
| 8.3% | 9.4ms | 7.5% | 8.5ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:75` |
| 7.9% | 8.9ms | 5.8% | 6.6ms | `push` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:322` |
| 7.2% | 8.1ms | 0.0% | 0us | `buildAppendTarget` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:224` |
| 7.2% | 8.1ms | 7.2% | 8.1ms | `stringify` | `[native code]` |
| 7.0% | 8.0ms | 7.0% | 8.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:20` |
| 6.1% | 6.9ms | 0.0% | 0us | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:399` |
| 6.1% | 6.9ms | 0.0% | 0us | `pushHistory` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:333` |
| 5.9% | 6.6ms | 0.0% | 0us | `foldWireRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:104` |
| 5.3% | 6.0ms | 5.3% | 6.0ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:400` |
| 5.2% | 5.9ms | 0.0% | 0us | `migrateJournalRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:189` |
| 4.1% | 4.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:52` |
| 4.1% | 4.6ms | 0.0% | 0us | `(anonymous)` | `[native code]` |
| 3.5% | 3.9ms | 0.0% | 0us | `apply` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:230` |
| 3.5% | 3.9ms | 0.0% | 0us | `appendMessage` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:350` |
| 3.4% | 3.9ms | 3.4% | 3.9ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:100` |
| 3.4% | 3.8ms | 0.0% | 0us | `internal:fs/streams` | `internal:fs/streams:2` |
| 3.4% | 3.8ms | 0.0% | 0us | `get WriteStream` | `node:fs:797` |
| 3.1% | 3.5ms | 3.1% | 3.5ms | `buildAppendTarget` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:213` |
| 2.8% | 3.2ms | 2.8% | 3.2ms | `buildAppendTarget` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:208` |
| 2.7% | 3.0ms | 2.7% | 3.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:15` |
| 2.4% | 2.7ms | 2.4% | 2.7ms | `apply` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:227` |
| 2.3% | 2.6ms | 1.5% | 1.7ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:98` |
| 2.1% | 2.4ms | 2.1% | 2.4ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:397` |
| 2.0% | 2.3ms | 0.0% | 0us | `internal:stream` | `internal:stream:2` |
| 2.0% | 2.3ms | 0.0% | 0us | `node:stream` | `node:stream:2` |
| 2.0% | 2.3ms | 2.0% | 2.3ms | `cloneObject` | `[native code]` |
| 1.9% | 2.2ms | 1.9% | 2.2ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts` |
| 1.9% | 2.2ms | 1.9% | 2.2ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:96` |
| 1.9% | 2.1ms | 0.8% | 991us | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:406` |
| 1.8% | 2.1ms | 1.8% | 2.1ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:113` |
| 1.7% | 2.0ms | 1.7% | 2.0ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:106` |
| 1.7% | 2.0ms | 1.7% | 2.0ms | `get` | `[native code]` |
| 1.7% | 1.9ms | 1.7% | 1.9ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:38` |
| 1.7% | 1.9ms | 1.7% | 1.9ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:401` |
| 1.5% | 1.8ms | 1.5% | 1.8ms | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:407` |
| 1.5% | 1.7ms | 1.5% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:79` |
| 1.5% | 1.6ms | 1.5% | 1.6ms | `reduce` | `[native code]` |
| 1.1% | 1.3ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 1.1% | 1.3ms | 0.0% | 0us | `internal:streams/legacy` | `internal:streams/legacy:2` |
| 1.1% | 1.3ms | 0.0% | 0us | `internal:streams/pipeline` | `internal:streams/pipeline:2` |
| 1.1% | 1.3ms | 0.0% | 0us | `internal:streams/compose` | `internal:streams/compose:2` |
| 1.0% | 1.1ms | 1.0% | 1.1ms | `delete` | `[native code]` |
| 1.0% | 1.1ms | 1.0% | 1.1ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:33` |
| 0.9% | 1.1ms | 0.0% | 0us | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:104` |
| 0.9% | 1.0ms | 0.0% | 0us | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:112` |
| 0.9% | 1.0ms | 0.9% | 1.0ms | `selectCandidate` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:168` |
| 0.9% | 1.0ms | 0.0% | 0us | `buildAppendTarget` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:223` |
| 0.9% | 1.0ms | 0.9% | 1.0ms | `wireTurnInputOriginKind` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:296` |
| 0.9% | 1.0ms | 0.9% | 1.0ms | `matchWireTurnInputRecords` | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:118` |
| 0.8% | 1.0ms | 0.8% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:14` |
| 0.8% | 985us | 0.8% | 985us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:25` |
| 0.8% | 960us | 0.8% | 960us | `pushHistoryEntry` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:337` |
| 0.7% | 902us | 0.7% | 902us | `push` | `[native code]` |
| 0.7% | 849us | 0.7% | 849us | `appendLoopEvent` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:408` |

## Function Details

### `map`
`[native code]` | Self: 9.9% (11.2ms) | Total: 31.0% (35.0ms) | Samples: 9

**Called by:**
- `matchWireTurnInputRecords` (14)
- `foldWireRecords` (6)
- `foldWireRecords` (4)
- `migrateJournalRecords` (4)

**Calls:**
- `buildAppendTarget` (7)
- `buildAppendTarget` (3)
- `(anonymous)` (2)
- `buildAppendTarget` (2)
- `(anonymous)` (2)
- `(anonymous)` (1)
- `buildAppendTarget` (1)
- `reduce` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:75` | Self: 7.5% (8.5ms) | Total: 8.3% (9.4ms) | Samples: 7

**Called by:**
- `foldWireRecords` (8)

**Calls:**
- `push` (1)

### `stringify`
`[native code]` | Self: 7.2% (8.1ms) | Total: 7.2% (8.1ms) | Samples: 7

**Called by:**
- `buildAppendTarget` (7)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:20` | Self: 7.0% (8.0ms) | Total: 7.0% (8.0ms) | Samples: 2

### `push`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:322` | Self: 5.8% (6.6ms) | Total: 7.9% (8.9ms) | Samples: 6

**Called by:**
- `pushHistoryEntry` (8)

**Calls:**
- `cloneObject` (2)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:400` | Self: 5.3% (6.0ms) | Total: 5.3% (6.0ms) | Samples: 4

**Called by:**
- `apply` (4)

### `anonymous`
`[native code]` | Self: 4.1% (4.6ms) | Total: 16.3% (18.4ms) | Samples: 4

**Called by:**
- `internal:fs/streams` (3)
- `get WriteStream` (3)
- `node:stream` (2)
- `internal:stream` (2)
- `internal:streams/compose` (1)
- `internal:streams/pipeline` (1)
- `internal:streams/legacy` (1)
- `(anonymous)` (1)
- `internal:streams/duplex` (1)

**Calls:**
- `internal:fs/streams` (3)
- `node:stream` (2)
- `internal:stream` (2)
- `internal:streams/compose` (1)
- `internal:streams/pipeline` (1)
- `internal:streams/legacy` (1)
- `internal:streams/duplex` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:100` | Self: 3.4% (3.9ms) | Total: 3.4% (3.9ms) | Samples: 4

**Called by:**
- `foldWireRecords` (4)

### `buildAppendTarget`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:213` | Self: 3.1% (3.5ms) | Total: 3.1% (3.5ms) | Samples: 3

**Called by:**
- `map` (3)

### `buildAppendTarget`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:208` | Self: 2.8% (3.2ms) | Total: 2.8% (3.2ms) | Samples: 2

**Called by:**
- `map` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:15` | Self: 2.7% (3.0ms) | Total: 2.7% (3.0ms) | Samples: 3

### `apply`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:237` | Self: 2.6% (2.9ms) | Total: 22.2% (25.1ms) | Samples: 2

**Called by:**
- `foldWireRecords` (21)

**Calls:**
- `appendLoopEvent` (6)
- `appendLoopEvent` (4)
- `appendLoopEvent` (2)
- `appendLoopEvent` (2)
- `appendLoopEvent` (2)
- `appendLoopEvent` (2)
- `appendLoopEvent` (1)

### `apply`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:227` | Self: 2.4% (2.7ms) | Total: 2.4% (2.7ms) | Samples: 2

**Called by:**
- `foldWireRecords` (2)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:397` | Self: 2.1% (2.4ms) | Total: 2.1% (2.4ms) | Samples: 2

**Called by:**
- `apply` (2)

### `cloneObject`
`[native code]` | Self: 2.0% (2.3ms) | Total: 2.0% (2.3ms) | Samples: 2

**Called by:**
- `push` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts` | Self: 1.9% (2.2ms) | Total: 1.9% (2.2ms) | Samples: 2

**Called by:**
- `map` (2)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:96` | Self: 1.9% (2.2ms) | Total: 1.9% (2.2ms) | Samples: 2

**Called by:**
- `foldWireRecords` (2)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:113` | Self: 1.8% (2.1ms) | Total: 1.8% (2.1ms) | Samples: 2

**Called by:**
- `foldWireRecords` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:106` | Self: 1.7% (2.0ms) | Total: 1.7% (2.0ms) | Samples: 2

**Called by:**
- `map` (2)

### `get`
`[native code]` | Self: 1.7% (2.0ms) | Total: 1.7% (2.0ms) | Samples: 2

**Called by:**
- `matchWireTurnInputRecords` (1)
- `matchWireTurnInputRecords` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:38` | Self: 1.7% (1.9ms) | Total: 1.7% (1.9ms) | Samples: 1

**Called by:**
- `foldWireRecords` (1)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:401` | Self: 1.7% (1.9ms) | Total: 1.7% (1.9ms) | Samples: 2

**Called by:**
- `apply` (2)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:407` | Self: 1.5% (1.8ms) | Total: 1.5% (1.8ms) | Samples: 2

**Called by:**
- `apply` (2)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:79` | Self: 1.5% (1.7ms) | Total: 1.5% (1.7ms) | Samples: 1

**Called by:**
- `map` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:98` | Self: 1.5% (1.7ms) | Total: 2.3% (2.6ms) | Samples: 2

**Called by:**
- `foldWireRecords` (3)

**Calls:**
- `get` (1)

### `reduce`
`[native code]` | Self: 1.5% (1.6ms) | Total: 1.5% (1.6ms) | Samples: 1

**Called by:**
- `map` (1)

### `foldWireRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:111` | Self: 1.4% (1.6ms) | Total: 29.6% (33.4ms) | Samples: 1

**Called by:**
- `(module)` (28)

**Calls:**
- `apply` (21)
- `apply` (4)
- `apply` (2)

### `delete`
`[native code]` | Self: 1.0% (1.1ms) | Total: 1.0% (1.1ms) | Samples: 1

**Called by:**
- `appendLoopEvent` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:33` | Self: 1.0% (1.1ms) | Total: 1.0% (1.1ms) | Samples: 1

### `selectCandidate`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:168` | Self: 0.9% (1.0ms) | Total: 0.9% (1.0ms) | Samples: 1

**Called by:**
- `matchWireTurnInputRecords` (1)

### `wireTurnInputOriginKind`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:296` | Self: 0.9% (1.0ms) | Total: 0.9% (1.0ms) | Samples: 1

**Called by:**
- `buildAppendTarget` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:118` | Self: 0.9% (1.0ms) | Total: 0.9% (1.0ms) | Samples: 1

**Called by:**
- `foldWireRecords` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:14` | Self: 0.8% (1.0ms) | Total: 0.8% (1.0ms) | Samples: 1

### `pushHistoryEntry`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:341` | Self: 0.8% (1.0ms) | Total: 8.8% (9.9ms) | Samples: 1

**Called by:**
- `pushHistory` (6)
- `appendMessage` (3)

**Calls:**
- `push` (8)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:406` | Self: 0.8% (991us) | Total: 1.9% (2.1ms) | Samples: 1

**Called by:**
- `apply` (2)

**Calls:**
- `delete` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:25` | Self: 0.8% (985us) | Total: 0.8% (985us) | Samples: 1

### `pushHistoryEntry`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:337` | Self: 0.8% (960us) | Total: 0.8% (960us) | Samples: 1

**Called by:**
- `appendMessage` (1)

### `push`
`[native code]` | Self: 0.7% (902us) | Total: 0.7% (902us) | Samples: 1

**Called by:**
- `matchWireTurnInputRecords` (1)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:408` | Self: 0.7% (849us) | Total: 0.7% (849us) | Samples: 1

**Called by:**
- `apply` (1)

### `appendLoopEvent`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:399` | Self: 0.0% (0us) | Total: 6.1% (6.9ms) | Samples: 0

**Called by:**
- `apply` (6)

**Calls:**
- `pushHistory` (6)

### `buildAppendTarget`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:223` | Self: 0.0% (0us) | Total: 0.9% (1.0ms) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `wireTurnInputOriginKind` (1)

### `foldWireRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:110` | Self: 0.0% (0us) | Total: 9.3% (10.5ms) | Samples: 0

**Called by:**
- `(module)` (8)

**Calls:**
- `map` (4)
- `migrateJournalRecords` (4)

### `get WriteStream`
`node:fs:797` | Self: 0.0% (0us) | Total: 3.4% (3.8ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `anonymous` (3)

### `internal:streams/compose`
`internal:streams/compose:2` | Self: 0.0% (0us) | Total: 1.1% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:112` | Self: 0.0% (0us) | Total: 0.9% (1.0ms) | Samples: 0

**Called by:**
- `foldWireRecords` (1)

**Calls:**
- `selectCandidate` (1)

### `internal:streams/legacy`
`internal:streams/legacy:2` | Self: 0.0% (0us) | Total: 1.1% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `buildAppendTarget`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:224` | Self: 0.0% (0us) | Total: 7.2% (8.1ms) | Samples: 0

**Called by:**
- `map` (7)

**Calls:**
- `stringify` (7)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:79` | Self: 0.0% (0us) | Total: 15.7% (17.8ms) | Samples: 0

**Called by:**
- `foldWireRecords` (14)

**Calls:**
- `map` (14)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 1.1% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `apply`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:230` | Self: 0.0% (0us) | Total: 3.5% (3.9ms) | Samples: 0

**Called by:**
- `foldWireRecords` (4)

**Calls:**
- `appendMessage` (4)

### `pushHistory`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:333` | Self: 0.0% (0us) | Total: 6.1% (6.9ms) | Samples: 0

**Called by:**
- `appendLoopEvent` (6)

**Calls:**
- `pushHistoryEntry` (6)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:45` | Self: 0.0% (0us) | Total: 83.2% (94.0ms) | Samples: 0

**Calls:**
- `foldWireRecords` (37)
- `foldWireRecords` (28)
- `foldWireRecords` (8)
- `foldWireRecords` (6)

### `foldWireRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:99` | Self: 0.0% (0us) | Total: 38.4% (43.4ms) | Samples: 0

**Called by:**
- `(module)` (37)

**Calls:**
- `matchWireTurnInputRecords` (14)
- `matchWireTurnInputRecords` (8)
- `matchWireTurnInputRecords` (4)
- `matchWireTurnInputRecords` (3)
- `matchWireTurnInputRecords` (2)
- `matchWireTurnInputRecords` (2)
- `matchWireTurnInputRecords` (1)
- `matchWireTurnInputRecords` (1)
- `matchWireTurnInputRecords` (1)
- `matchWireTurnInputRecords` (1)

### `internal:streams/pipeline`
`internal:streams/pipeline:2` | Self: 0.0% (0us) | Total: 1.1% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`[native code]` | Self: 0.0% (0us) | Total: 4.1% (4.6ms) | Samples: 0

**Called by:**
- `(module)` (4)

**Calls:**
- `get WriteStream` (3)
- `anonymous` (1)

### `appendMessage`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:350` | Self: 0.0% (0us) | Total: 3.5% (3.9ms) | Samples: 0

**Called by:**
- `apply` (4)

**Calls:**
- `pushHistoryEntry` (3)
- `pushHistoryEntry` (1)

### `matchWireTurnInputRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts:104` | Self: 0.0% (0us) | Total: 0.9% (1.1ms) | Samples: 0

**Called by:**
- `foldWireRecords` (1)

**Calls:**
- `get` (1)

### `migrateJournalRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:189` | Self: 0.0% (0us) | Total: 5.2% (5.9ms) | Samples: 0

**Called by:**
- `foldWireRecords` (4)

**Calls:**
- `map` (4)

### `internal:fs/streams`
`internal:fs/streams:2` | Self: 0.0% (0us) | Total: 3.4% (3.8ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `anonymous` (3)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts:52` | Self: 0.0% (0us) | Total: 4.1% (4.6ms) | Samples: 0

**Calls:**
- `(anonymous)` (4)

### `internal:stream`
`internal:stream:2` | Self: 0.0% (0us) | Total: 2.0% (2.3ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `node:stream`
`node:stream:2` | Self: 0.0% (0us) | Total: 2.0% (2.3ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `foldWireRecords`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts:104` | Self: 0.0% (0us) | Total: 5.9% (6.6ms) | Samples: 0

**Called by:**
- `(module)` (6)

**Calls:**
- `map` (6)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 30.3% | 34.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\replayBuilder\fold.ts` |
| 28.6% | 32.3ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\wire\turnInput.ts` |
| 28.4% | 32.1ms | `[native code]` |
| 12.5% | 14.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\test\agent\replayBuilder\replay.bench.ts` |
