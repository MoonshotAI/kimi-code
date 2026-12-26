import { describe, expect, it } from 'vitest';
import type { ChatTurn, ToolCall } from '../../../src/renderer/core/client/types';
import { createLineArrivals } from '../../../src/renderer/features/chat/lineArrivals';

const tool = (id: string): ToolCall => ({ id, name: 'ThreadCreate', arg: '{}', status: 'done' });
const turn = (id: string, ...tools: string[]): ChatTurn => ({ id, role: 'assistant', no: 0, text: '', tools: tools.map(tool) });

describe('line arrivals (result icons play only for new lines)', () => {
  it('keeps lines that were there when the chat opened or finished loading still', () => {
    const lines = createLineArrivals();
    lines.sync({ sessionId: 's1', turns: [], loading: true });
    expect(lines.claim('t1', 'tower-approve')).toBe(false);
    lines.sync({ sessionId: 's1', turns: [turn('t1', 'a'), turn('t2', 'b')], loading: false });
    expect(lines.claim('a', 'tower-approve')).toBe(false);
    expect(lines.claim('t2', 'tower-report-landed')).toBe(false);
  });

  it('plays a line that arrives while the chat is open, once', () => {
    const lines = createLineArrivals();
    const first = turn('t1', 'a');
    lines.sync({ sessionId: 's1', turns: [first], loading: false });
    first.tools!.push(tool('b'));
    expect(lines.claim('b', 'tower-start-thread')).toBe(true);
    expect(lines.claim('b', 'tower-start-thread')).toBe(false);
    lines.sync({ sessionId: 's1', turns: [first, turn('t2')], loading: false });
    expect(lines.claim('t2', 'tower-report-landed')).toBe(true);
  });

  it('treats older history and other sessions as known', () => {
    const lines = createLineArrivals();
    lines.sync({ sessionId: 's1', turns: [turn('t5', 'e')], loading: false });
    lines.sync({ sessionId: 's1', turns: [turn('t3', 'c'), turn('t4'), turn('t5', 'e')], loading: false });
    expect(lines.claim('c', 'tower-merge')).toBe(false);
    expect(lines.claim('t4', 'coordinator')).toBe(false);
    lines.sync({ sessionId: 's2', turns: [turn('u1', 'x')], loading: false });
    expect(lines.claim('x', 'tower-merge')).toBe(false);
  });

  it('reopening the chat starts again from a still transcript', () => {
    const turns = [turn('t1', 'a'), turn('t2', 'b')];
    const reopened = createLineArrivals();
    reopened.sync({ sessionId: 's1', turns, loading: false });
    expect(reopened.claim('b', 'tower-approve')).toBe(false);
  });
});
