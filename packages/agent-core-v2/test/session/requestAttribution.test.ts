import { expect, it, vi } from 'vitest';

import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';

const model = { model: 'main-model', provider: 'example', isKfc: false };

it('keeps the dispatch owner when a queued agent and its descendant start after the parent advances', () => {
  const service = new SessionRequestAttributionService();
  const record = vi.fn();
  service.noteModel('main', 1, 1, model);
  service.noteActiveRequest('main', 'first', true, { turnId: 1, step: 1 });
  const launch = service.captureSubagentDispatch('child', 'main');
  service.noteModel('main', 1, 2, model);
  const finished = service.finishModelSteps('main', 1, record);
  service.noteModel('main', 2, 1, model);
  service.noteActiveRequest('main', 'second', true, { turnId: 2, step: 1 });
  expect(launch(4).parentRequestId).toBe('first');
  expect(record).not.toHaveBeenCalled();
  service.noteModel('child', 4, 1, { ...model, model: 'helper' });
  service.noteModel('child', 4, 2, { ...model, model: 'helper' });
  service.captureSubagentDispatch('nested', 'child')(0);
  service.noteModel('nested', 0, 1, { ...model, model: 'nested-helper' });
  expect(record.mock.calls).toEqual(['helper', 'nested-helper'].map(name => [{
    agentId: 'main', turnId: 1, parentRequestId: 'first',
    modelStep: { ...model, model: name, role: 'subagent', step: 1 },
  }]));
  expect(finished).toHaveLength(2);
  expect(service.finishModelSteps('main', 2)).toEqual([{ ...model, requestId: 'second', role: 'step', step: 1 }]);
  service.dispose();
});

it('keeps early models in the original record and does not invent a request for an aborted child', () => {
  const service = new SessionRequestAttributionService();
  const record = vi.fn();
  service.noteModel('main', 0, 1, model);
  service.captureSubagentDispatch('early', 'main')(0);
  service.captureSubagentDispatch('aborted', 'main')(0);
  const helper = { ...model, model: 'helper' };
  service.noteModel('early', 0, 1, helper);
  expect(service.finishModelSteps('main', 0, record)).toEqual([
    { ...model, role: 'step', step: 1 },
    { ...helper, role: 'subagent', step: 1 },
  ]);
  expect(service.finishModelSteps('aborted', 0)).toBeUndefined();
  service.noteModel('early', 0, 2, helper);
  expect(record).not.toHaveBeenCalled();
  service.dispose();
});
