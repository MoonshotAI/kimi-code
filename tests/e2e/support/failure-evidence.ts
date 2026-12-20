import type { RecordStep, RunRecord } from './run-record';
import { VERB_NAMES } from './verbs';

const verbs = new Set<string>(VERB_NAMES);
const actionName = (action: string) => action.replace(/^(?:secondTerminal|secondClient)\./, '');

type Phase = 'launch' | 'closing' | 'cleanup' | 'action' | 'assertion' | 'target' | 'unseen' | 'related' | 'other' | 'overlap' | 'unknown';

export interface FailureEvidence {
  readonly phase: Phase;
  readonly step?: number;
  readonly action?: string;
  readonly target?: string;
  readonly calls: readonly number[];
  readonly related?: number;
  readonly relatedStatus?: RecordStep['status'];
  readonly signals: readonly string[];
}

function targetOf(record: RunRecord): string | undefined {
  if (!record.case.file.startsWith('self-test/')) return undefined;
  const name = /^([a-z][a-zA-Z0-9]{0,63}) (?:positive|negative): /.exec(record.case.title)?.[1];
  if (!name) return undefined;
  const file = name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
  return record.case.file === `self-test/${file}.spec.ts` ? name : undefined;
}

function binding(record: RunRecord): RecordStep | undefined {
  const { attempt, failure, steps } = record;
  if (attempt.status !== 'failed' || !failure?.message || failure.step === null || record.problems.length) return undefined;
  if (steps.some((step, i) => step.index !== i + 1 || step.interrupted || step.endMs < step.startMs)) return undefined;
  const matches = steps.filter(step => step.status === 'failed' && step.error === failure.message);
  return matches.length === 1 && matches[0]?.index === failure.step ? matches[0] : undefined;
}

function signalsOf(record: RunRecord): string[] {
  const signals = new Set<string>();
  const problems = record.closing?.problems ?? [];
  for (const problem of problems) {
    if (problem.startsWith('The fake model reported problems:')) signals.add('模型对账');
    if (problem.startsWith('The fake Kimi services reported problems:')) signals.add('服务替身对账');
    if (problem.startsWith('Pasted image at main request ')) signals.add('粘贴图片核对');
    if (problem.startsWith('The workspace differs from what the scenario declared:')) signals.add('工作区变化');
  }
  if ([...problems, record.failure?.message].some(message => message?.includes('address(es) outside this machine; only the fake model may be contacted:'))) {
    signals.add('网络守卫');
  }
  if (record.desktopCleanup?.home === 'failed' || record.desktopCleanup?.pending.length) signals.add('桌面退出清理');
  if (/^TestkitError: Could not remove .* within .* still holds or protects a file/.test(record.failure?.message ?? '')) {
    signals.add('临时目录删除报错');
  }
  for (const step of record.steps) {
    if (actionName(step.action) !== 'stop' || !step.requests?.length) continue;
    for (const index of step.requests) {
      const request = record.model[index];
      if (request?.index !== index || request.lane !== 'main') continue;
      const sent = record.steps[step.index - 2];
      const args = sent?.params?.['args'];
      const same = sent?.action === step.action.replace(/stop$/, 'send') && Array.isArray(args)
        && args[0] === request.lastUserText && request.lastUserText.length > 0 && request.lastUserText.length < 200;
      signals.add(`第 ${step.index} 步停止期间收到主通道请求 #${index}${same ? '，与上一步发送的文字相同' : ''}${request.state === 'aborted' ? '，最终中止' : ''}`);
    }
  }
  return [...signals];
}

export function failureEvidence(record: RunRecord): FailureEvidence | undefined {
  if (record.attempt.status === 'passed' || record.attempt.status === 'skipped') return undefined;
  const target = targetOf(record);
  const calls = record.steps.filter(step => actionName(step.action) === target);
  const evidence = { target, calls: calls.map(step => step.index), signals: signalsOf(record) };
  const step = binding(record);
  if (!step) {
    const cleanup = record.desktopCleanup;
    const late = cleanup?.home === 'failed' || (cleanup?.home === 'removed' && cleanup.pending.length > 0);
    return { ...evidence, phase: late && record.closing?.ran && !record.problems.length ? 'cleanup' : 'unknown' };
  }
  const { action, index } = step;
  const at = { ...evidence, step: index, action };
  if (action === 'launch') return { ...at, phase: 'launch' };
  if (action === 'closing') return { ...at, phase: record.closing?.ran ? 'closing' : 'unknown' };
  if (!target) return { ...at, phase: action === 'expect' ? 'assertion' : 'action' };
  if (calls.includes(step)) return { ...at, phase: 'target' };
  if (!calls.length) return { ...at, phase: action === 'expect' ? 'unknown' : 'unseen' };
  const concurrent = calls.filter(call => call.endMs >= step.startMs && call.startMs <= step.endMs);
  if (action === 'expect' && step.location?.startsWith('self-test/')) {
    const related = concurrent.filter(call => call.location === step.location);
    const [call] = related;
    if (related.length === 1 && call) return { ...at, phase: 'related', related: call.index, relatedStatus: call.status };
  }
  return { ...at, phase: concurrent.length ? 'overlap' : 'other' };
}

export function evidenceText(evidence: FailureEvidence): string {
  const { action, step, target, calls, related, phase, signals } = evidence;
  const name = action && (verbs.has(actionName(action)) || actionName(action) === target || /^(?:expect|launch|closing|workspace\.\w+)$/.test(action)) ? action : '操作';
  const at = `第 ${step} 步 ${name}`;
  const targetCalls = target && calls.length ? `${target} 在第 ${calls.slice(0, 6).join('、')}${calls.length > 6 ? ' 等' : ''} 步有调用记录` : '';
  const lines: Record<Phase, string> = {
    launch: '启动阶段失败',
    closing: '正文通过，收尾核对失败',
    cleanup: '桌面退出清理异常',
    action: at,
    assertion: `第 ${step} 步断言失败`,
    target: at,
    unseen: `${at}，未见目标 ${target} 的调用记录`,
    related: `第 ${step} 步断言失败，同位置的第 ${related} 步 ${target} ${evidence.relatedStatus === 'passed' ? '返回成功' : '也报错'}`,
    other: at,
    overlap: `${at}，与目标动作的先后未确认`,
    unknown: '无法将外层错误唯一对应到已完成的步骤',
  };
  return [lines[phase], phase !== 'related' && (phase !== 'target' || calls.length > 1) ? targetCalls : '', ...signals].filter(Boolean).join(' · ');
}
