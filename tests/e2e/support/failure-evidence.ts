import type { ActionCall, CheckSource } from './record-data';
import type { RecordStep, RunRecord } from './run-record';
import { VERB_NAMES } from './verbs';

const verbs = new Set<string>(VERB_NAMES);
const actionName = (action: string) => action.replace(/^(?:secondTerminal|secondClient)\./, '');
const otherActions = new Set(['expect', 'launch', 'closing', 'workspace.write', 'workspace.expectFile', 'workspace.git', 'workspace.expectMissing', 'workspace.worktrees']);

type Phase = 'launch' | 'closing' | 'cleanup' | 'action' | 'assertion' | 'target' | 'unseen' | 'related' | 'other' | 'overlap' | 'model-wait' | 'unknown';

export interface FailureEvidence {
  readonly phase: Phase;
  readonly step?: number;
  readonly action?: string;
  readonly target?: string;
  readonly targetSource?: 'declaration' | 'title';
  readonly calls: readonly number[];
  readonly related?: number;
  readonly relatedStatus?: RecordStep['status'];
  readonly signals: readonly string[];
}

function targetOf(record: RunRecord): string | undefined {
  if (!record.case.file.startsWith('self-test/')) return undefined;
  if (record.case.selfTest) {
    const { verb } = record.case.selfTest;
    return verbs.has(verb) ? verb : undefined;
  }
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

const checks: Record<CheckSource, string> = {
  model: '模型对账', service: '服务替身对账', network: '网络守卫', image: '粘贴图片核对',
  workspace: '工作区变化', cache: '缓存对账', process: '进程退出检查',
  'web-page': 'Web 页面检查失败，服务退出码 0',
};

function callSignal(record: RunRecord, step: RecordStep): string | undefined {
  const id = step.callId;
  if (!record.calls || typeof id !== 'string') return undefined;
  const matches = record.calls.filter(call => call.step === id);
  const call = matches[0];
  if (!call || matches.length !== 1 || call.action !== step.action) return undefined;
  const progress: Record<ActionCall['phase'], string> = {
    entered: '进入动作，未确认参数通过', validated: '参数已通过，未分发',
    dispatch: '已进入分发', driver: '已进入驱动',
  };
  if (!Object.hasOwn(progress, call.phase)) return undefined;
  const facts = [progress[call.phase]];
  if (call.input === 'queue-key') facts.push('已发送排队快捷键');
  if (call.input === 'interrupt-click') facts.push('已点击停止');
  if (call.input === 'escape') facts.push('已发送 Esc');
  if (call.input === 'cancel-notification') facts.push('已发送取消通知');
  if (call.observed === 'queued') facts.push('队列已显示');
  if (call.observed === 'stopped') facts.push('已观察到停止');
  if (call.observed === 'reply-found') facts.push('回复匹配');
  if (call.observed === 'reply-missing') facts.push('未找到目标回复');
  if (call.observed === 'reply-hidden') facts.push('目标回复在页面里但看不见');
  if (call.observed === 'reply-repeated') facts.push('目标回复重复');
  if (call.outcome === 'returned') facts.push('调用已返回');
  if (call.outcome === 'threw') facts.push('调用抛错');
  return facts.join('，');
}

function legacyChecks(record: RunRecord, signals: Set<string>): void {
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
  if (/^TestkitError: Could not remove .* within .* still holds or protects a file/.test(record.failure?.message ?? '')) {
    signals.add('临时目录删除报错');
  }
}

function signalsOf(record: RunRecord): string[] {
  const signals = new Set<string>();
  for (const check of record.checks ?? []) {
    if (Object.hasOwn(checks, check)) signals.add(checks[check]);
  }
  if (!record.calls) legacyChecks(record, signals);
  if (record.cleanupError === 'home') signals.add('临时目录删除报错');
  if (record.cleanupError === 'services') signals.add('服务关闭报错');
  if (record.desktopCleanup?.home === 'failed' || record.desktopCleanup?.pending.length) signals.add('桌面退出清理');
  for (const step of record.steps) {
    if (actionName(step.action) !== 'stop' || !step.requests?.length) continue;
    for (const index of step.requests) {
      const request = record.model[index];
      if (!Number.isSafeInteger(index) || request?.index !== index || request.lane !== 'main') continue;
      const sent = record.steps[step.index - 2];
      const args = sent?.params?.['args'];
      const same = sent?.action === step.action.replace(/stop$/, 'send') && Array.isArray(args)
        && args[0] === request.lastUserText && request.lastUserText.length > 0 && request.lastUserText.length < 200;
      signals.add(`第 ${step.index} 步停止期间收到主通道请求 #${index}${same ? '，与上一步发送的文字相同' : ''}${request.state === 'aborted' ? '，最终中止' : ''}`);
    }
  }
  return [...signals];
}

function holdSignals(record: RunRecord): string[] | undefined {
  const hold = record.failure?.hold;
  if (!hold || record.failure?.step !== null || record.attempt.status !== 'failed' || record.problems.length) return undefined;
  const { waitStartedMs, timedOutMs, teardownStartedMs, observedMs, reachedMs, requestIndex, beforeUnit } = hold;
  if (![waitStartedMs, timedOutMs, teardownStartedMs, observedMs].every(Number.isFinite) ||
      waitStartedMs > timedOutMs || timedOutMs > teardownStartedMs || teardownStartedMs > observedMs) return undefined;
  const signals = [`等待 ${timedOutMs - waitStartedMs} 毫秒`];
  if (beforeUnit !== undefined) {
    if (!Number.isSafeInteger(beforeUnit) || beforeUnit < 0) return undefined;
    signals.push(beforeUnit === 0 ? '预定在首个单元前暂停' : `预定在输出 ${beforeUnit} 个单元后暂停`);
  }
  if (requestIndex === undefined) {
    return reachedMs === undefined ? [...signals, '截至记录时未见匹配的请求'] : undefined;
  }
  const request = record.model[requestIndex];
  if (!request || request.index !== requestIndex || !Number.isFinite(request.receivedMs) || request.receivedMs > observedMs) return undefined;
  const { settledMs } = request;
  if (settledMs !== null && (!Number.isFinite(settledMs) || settledMs < request.receivedMs || settledMs > observedMs)) return undefined;
  const delta = request.receivedMs - timedOutMs;
  const received = delta > 0 ? `超时后 ${delta} 毫秒收到` : delta < 0 ? '超时前已收到' : '超时同一毫秒收到';
  signals.push(`请求 #${requestIndex} 在${received}`);
  if (reachedMs === undefined) {
    signals.push('截至记录时未到达挂起点');
  } else {
    if (!Number.isFinite(reachedMs) || reachedMs < timedOutMs || reachedMs < request.receivedMs || reachedMs > (settledMs ?? observedMs)) return undefined;
    signals.push(reachedMs === timedOutMs ? '与超时同一毫秒到达挂起点' : `超时后 ${reachedMs - timedOutMs} 毫秒到达挂起点`);
  }
  if (request.state === 'aborted' && settledMs !== null) {
    if (settledMs === teardownStartedMs) signals.push('中止与开始收尾在同一毫秒，先后未确认');
    else signals.push(settledMs > teardownStartedMs ? '收尾期间中止' : '收尾前中止');
  }
  return signals;
}

export function failureEvidence(record: RunRecord): FailureEvidence | undefined {
  if (record.attempt.status === 'passed' || record.attempt.status === 'skipped') return undefined;
  const target = targetOf(record);
  const calls = record.steps.filter(step => actionName(step.action) === target);
  const evidence = {
    target, calls: calls.map(step => step.index), signals: signalsOf(record),
    ...(target ? { targetSource: record.case.selfTest ? 'declaration' as const : 'title' as const } : {}),
  };
  const step = binding(record);
  if (record.cleanupError && record.closing?.ran && !record.closing.problems.length && !record.problems.length) {
    return { ...evidence, phase: 'cleanup' };
  }
  if (!step) {
    const hold = holdSignals(record);
    if (hold) return { ...evidence, phase: 'model-wait', signals: [...hold, ...evidence.signals] };
    const cleanup = record.desktopCleanup;
    const late = cleanup?.home === 'failed' || (cleanup?.home === 'removed' && cleanup.pending.length > 0);
    const onlyCleanup = late && record.closing?.ran && !record.closing.problems.length && !record.problems.length;
    return { ...evidence, phase: onlyCleanup ? 'cleanup' : 'unknown' };
  }
  const { action, index } = step;
  const progress = callSignal(record, step);
  if (progress) evidence.signals.push(progress);
  const replay = record.tuiApproval;
  if (action === 'approve' && replay?.step === index && record.case.surface === 'tui') {
    evidence.signals.push(`TUI 录制中按 1 后第 ${replay.firstFrame} 帧出现与命令文字相符的批准行，末帧${replay.inLastFrame ? '仍可见' : '已不见'}`);
  }
  const at = { ...evidence, step: index, action };
  if (action === 'launch') return { ...at, phase: 'launch' };
  if (action === 'closing') return { ...at, phase: record.closing?.ran ? 'closing' : 'unknown' };
  if (!target) return { ...at, phase: action === 'expect' ? 'assertion' : 'action' };
  if (calls.includes(step)) return { ...at, phase: 'target' };
  if (!calls.length) {
    const traced = record.calls?.some(call => actionName(call.action) === target);
    if (traced) evidence.signals.push('存在目标调用，但未能对应步骤');
    const missing = record.case.selfTest && (!record.calls || !progress);
    return { ...at, phase: action === 'expect' || traced || missing ? 'unknown' : 'unseen' };
  }
  const concurrent = calls.filter(call => call.endMs >= step.startMs && call.startMs <= step.endMs);
  if (action === 'expect' && step.location?.startsWith('self-test/')) {
    const related = concurrent.filter(call => call.location === step.location);
    const [call] = related;
    if (related.length === 1 && call) {
      const observed = callSignal(record, call);
      if (observed) evidence.signals.push(observed);
      return { ...at, phase: 'related', related: call.index, relatedStatus: call.status };
    }
  }
  return { ...at, phase: concurrent.length ? 'overlap' : 'other' };
}

export function evidenceText(evidence: FailureEvidence): string {
  const { action, step, target, calls, related, phase, signals } = evidence;
  const name = action && (verbs.has(actionName(action)) || actionName(action) === target || otherActions.has(action)) ? action : '操作';
  const at = `第 ${step} 步 ${name}`;
  const targetCalls = target && calls.length ? `${target} 在第 ${calls.slice(0, 6).join('、')}${calls.length > 6 ? ' 等' : ''} 步有调用记录` : '';
  const lines: Record<Phase, string> = {
    launch: '启动阶段失败',
    closing: '正文通过，收尾核对失败',
    cleanup: '收尾之后的清理异常',
    'model-wait': '等待模型挂起点超时',
    action: at,
    assertion: `第 ${step} 步断言失败`,
    target: at,
    unseen: `${at}，未见目标 ${target} 的调用记录`,
    related: `第 ${step} 步断言失败，同位置的第 ${related} 步 ${target} ${evidence.relatedStatus === 'passed' ? '返回成功' : '也报错'}`,
    other: at,
    overlap: `${at}，与目标动作的先后未确认`,
    unknown: step ? `${at}，未确认与目标动作的关系` : '无法将外层错误唯一对应到已完成的步骤',
  };
  const showCalls = calls.length > 1 || (phase !== 'related' && phase !== 'target');
  return [lines[phase], showCalls ? targetCalls : '', ...signals.slice(0, 10), signals.length > 10 ? '更多证据见记录' : ''].filter(Boolean).join(' · ');
}
