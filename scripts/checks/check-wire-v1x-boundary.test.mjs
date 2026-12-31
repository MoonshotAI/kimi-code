import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkOutsideV1x,
  checkWireV1xLeaf,
  isCheckedFile,
  isRetiredModulePath,
  modulePathOf,
} from './check-wire-v1x-boundary.mjs';

const V1X = 'packages/agent-core-v2/src/wire/v1x/decode1x.ts';
const OUTSIDE = 'packages/kap-server/src/services/conversation.ts';

await test('isCheckedFile scans workspace sources and skips declarations, dependencies and the gate itself', () => {
  assert.equal(isCheckedFile(V1X), true);
  assert.equal(isCheckedFile('apps/vis/web/src/types.ts'), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/docs/wire-manifest.d.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/node_modules/x/index.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/check-wire-v1x-boundary.mjs'), false);
  assert.equal(isCheckedFile('scripts/checks/check-wire-v1x-boundary.test.mjs'), false);
});

await test('modulePathOf resolves aliases, package subpaths and engine-relative imports', () => {
  assert.equal(modulePathOf(OUTSIDE, '#/agent/loop/turnOps'), 'agent/loop/turnOps');
  assert.equal(modulePathOf(OUTSIDE, '@moonshot-ai/agent-core-v2/agent/replayBuilder/fold'), 'agent/replayBuilder/fold');
  assert.equal(modulePathOf('packages/agent-core-v2/src/agent/loop/journal.ts', './turnOps'), 'agent/loop/turnOps');
  assert.equal(modulePathOf('packages/agent-core-v2/src/wire/wireService.ts', './v1x/messageCodec'), 'wire/v1x/messageCodec');
  assert.equal(modulePathOf(OUTSIDE, '@moonshot-ai/core/loop/index'), undefined);
});

await test('isRetiredModulePath matches retired modules without matching contextFoldEvents or the declared v1x entry', () => {
  assert.equal(isRetiredModulePath('agent/loop/turnOps'), true);
  assert.equal(isRetiredModulePath('agent/replayBuilder/fold.ts'), true);
  assert.equal(isRetiredModulePath('agent/contextMemory/contextEvents'), true);
  assert.equal(isRetiredModulePath('agent/undo/undoAnchor'), true);
  assert.equal(isRetiredModulePath('wire/v1x/messageCodec'), true);
  assert.equal(isRetiredModulePath('agent/contextMemory/contextFoldEvents'), false);
  assert.equal(isRetiredModulePath('wire/v1x'), false);
  assert.equal(isRetiredModulePath('wire/v1x/index'), false);
});

await test('checkOutsideV1x rejects deep imports, retired identifiers and duplicate context fold token declarations', () => {
  const sources = {
    'packages/kap-server/src/a.ts': [
      "import { TurnEnded } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';",
      "const x = { turnKey: 1 };",
    ].join('\n'),
    'packages/agent-core-v2/src/features/b.ts': [
      "import { ContextClear } from '#/agent/contextMemory/contextFoldEvents';",
      'class Fake { static override readonly type = \'context.clear\'; }',
      'const reason: TurnEndReason = \'completed\';',
      'const e: TurnEndedEvent | undefined = undefined;',
    ].join('\n'),
    'packages/agent-core-v2/src/wire/wireService.ts': "import { toPersistentWireRecord } from './v1x/messageCodec';",
    'packages/node-sdk/src/local-dto.ts': 'export type TurnEnded = { readonly type: \'turn.ended\' }; const ok: TurnEnded = { type: \'turn.ended\' };',
  };
  const findings = checkOutsideV1x(Object.keys(sources), (file) => sources[file]);
  assert.equal(findings.some((line) => line.includes('forbidden 1.x wire deep import "@moonshot-ai/agent-core-v2/agent/loop/turnOps"')), true);
  assert.equal(findings.some((line) => line.includes('retired 1.x Event2 identifier "TurnEnded"')), true);
  assert.equal(findings.some((line) => line.includes('forbidden 1.x wire deep import "./v1x/messageCodec"')), true);
  assert.equal(findings.some((line) => line.includes('durable record token "context.clear" may only be declared')), true);
  assert.equal(findings.some((line) => line.includes('packages/node-sdk/src/local-dto.ts')), false);
  assert.equal(findings.some((line) => line.includes('TurnEndReason') || line.includes('TurnEndedEvent')), false);
});

await test('checkOutsideV1x accepts clean Core-event consumers and whitelisted contextFoldEvents', () => {
  const sources = {
    'packages/agent-core-v2/src/features/goal/goalService.ts': [
      "import { ContextAppendMessage } from '#/agent/contextMemory/contextFoldEvents';",
      "import { decode1xRecords } from '#/wire/v1x';",
      'const outcome: RecordedTurnEnd | undefined = undefined;',
    ].join('\n'),
    'packages/agent-core-v2/src/agent/contextMemory/contextFoldEvents.ts': 'export class ContextClear { static override readonly type = \'context.clear\'; }',
  };
  assert.deepEqual(checkOutsideV1x(Object.keys(sources), (file) => sources[file]), []);
});

await test('checkWireV1xLeaf enforces direct leaf entries and pins the transitive runtime closure', () => {
  const sources = {
    'packages/agent-core-v2/src/wire/v1x/decode1x.ts': [
      "import { resetFold } from '#/agent/contextMemory/loopEventFold';",
      "import type { ContextMessage } from '#/agent/contextMemory/types';",
      "import { bad } from '#/agent/loop/loopService';",
      "import { state } from '#/state/eventDispatcher';",
    ].join('\n'),
    'packages/agent-core-v2/src/agent/contextMemory/loopEventFold.ts': "import { bus } from '#/app/event/eventBus';",
    'packages/agent-core-v2/src/agent/loop/loopService.ts': 'export const bad = 1;',
    'packages/agent-core-v2/src/state/eventDispatcher.ts': 'export const state = 1;',
    'packages/agent-core-v2/src/app/event/eventBus.ts': 'export const bus = 1;',
  };
  const exists = (file) => file in sources;
  const { findings } = checkWireV1xLeaf({
    files: Object.keys(sources),
    readText: (file) => sources[file],
    fileExists: exists,
  });
  assert.equal(findings.some((line) => line.includes('"#/agent/loop/loopService" is not a registered pure reducer leaf')), true);
  assert.equal(findings.some((line) => line.includes('must not import "#/state/eventDispatcher"')), true);
  assert.equal(findings.some((line) => line.includes('runtime closure reaches forbidden upper-layer module packages/agent-core-v2/src/app/event/eventBus.ts')), true);
});

await test('checkWireV1xLeaf accepts a pure closure limited to registered leaves', () => {
  const sources = {
    'packages/agent-core-v2/src/wire/v1x/index.ts': "export { resetFold } from '#/agent/contextMemory/loopEventFold';",
    'packages/agent-core-v2/src/agent/contextMemory/loopEventFold.ts': [
      "import { freeze } from 'immer';",
      "import { isVacuousContentPart } from './vacuousContent';",
      'export const resetFold = () => freeze({});',
    ].join('\n'),
    'packages/agent-core-v2/src/agent/contextMemory/vacuousContent.ts': "export { isVacuousContentPart } from '@moonshot-ai/core/llm/message';",
  };
  const { findings, visited } = checkWireV1xLeaf({
    files: Object.keys(sources),
    readText: (file) => sources[file],
    fileExists: (file) => file in sources,
  });
  assert.deepEqual(findings, []);
  assert.equal(visited.size, 3);
});
