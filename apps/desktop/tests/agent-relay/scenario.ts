import { reactive, ref } from 'vue';
import { conversationToTurns, pendingPromptTurn } from '../../src/renderer/core/client/conversationToTurns';
import type { AgentMember, ChatTurn, QueuedPromptView, TaskItem } from '../../src/renderer/core/client/types';
import { canMessage, type AgentMessages, type AgentNote } from '../../src/renderer/features/chat/agentMessages';
import { tasksStore } from '../../src/renderer/client/stores/tasks';
import type { SessionTask } from '../../src/renderer/core/api';
function syncTaskStore(t: TaskItem): void {
  tasksStore().upsertTask(sid, 'main', { taskId: t.id, agentId: t.agentId, parentToolCallId: t.parentToolCallId, kind: t.kind, description: t.name, state: t.state === 'run' ? 'running' : t.state === 'done' ? 'completed' : t.state === 'cancelled' ? 'cancelled' : 'failed' } as unknown as SessionTask);
}

// In-memory ordinary conversation, no session service or model.
export const sid = 'example';
const options = new URLSearchParams(location.search);
export const correction = '只查验证码登录，先别改代码。密码登录都正常，先帮我定位验证码这条链路卡在哪一步。';
export const extra = '也查一下验证码过期后重发的情况。';
export const running = ref(true);
export const status = ref({ model: 'Kimi K3.1', modelId: 'kimi', ctxUsed: 1280, ctxMax: 262144, permission: 'manual' as const, branch: 'main', cwd: '/example', isGitRepo: true });
export const queued = ref<QueuedPromptView[]>([]);
export const members = reactive(new Map<string, AgentMember>());
export const tasks = ref<TaskItem[]>([]);
const notes = reactive(new Map<string, AgentNote>());
const brief = (s: string) => s.replace(/\s+/g, ' ');
export const mainTurns = ref<ChatTurn[]>([
  { id: 'request', no: 1, role: 'user', text: '排查登录失败：用户收得到验证码，但提交后一直提示登录失败。' },
  { id: 'work', no: 2, role: 'assistant', text: '我先看请求日志，同时让子 Agent 排查登录流程。', blocks: [{ kind: 'text', text: '我先看请求日志，同时让子 Agent 排查登录流程。' }] },
]);
function task(id: string, name: string, prompt: string, durationMs = 48000) {
  const toolCallId = `tool-${id}`;
  members.set(id, { id, name, prompt, toolCallId, kind: 'subagent', phase: 'working', status: 'running', subagentType: 'explore', model: 'kimi-k3.1' });
  tasks.value.push({ id: `task-${id}`, agentId: id, kind: 'subagent', name, state: 'run', timing: '', durationMs, meta: prompt, model: 'kimi-k3.1', parentToolCallId: toolCallId, runInBackground: true, output: ['排查中'] });
  mainTurns.value[1].blocks!.push({ kind: 'tool', tool: { id: toolCallId, name: 'Agent', status: 'ok', agentId: id, arg: JSON.stringify({ description: name, prompt, subagent_type: 'explore', run_in_background: true }) } });
  syncTaskStore(tasks.value.at(-1)!);
}
export function stopSubagent(taskId: string): void {
  const t = tasks.value.find((tk) => tk.id === taskId);
  if (!t || t.state !== 'run') return;
  t.state = 'cancelled';
  t.completedAt = new Date().toISOString();
  const member = members.get(t.agentId!);
  if (member) { member.status = 'cancelled'; member.phase = 'cancelled'; }
  syncTaskStore(t);
}
task('login', '登录排查', '排查登录失败的原因，重点看验证码提交和会话创建流程。');
if (options.has('two')) task('log', '日志检查', '核对请求日志里的报错。', 26000);
let seq = 0;
const later = (ms: number, fn: () => void) => window.setTimeout(fn, options.has('fast') ? ms / 10 : ms);

// Synthetic, independently keyed deliveries. Replays cannot duplicate either view.
export function deliver(note: AgentNote) {
  if (notes.has(note.id) || !members.has(note.agentId)) return;
  notes.set(note.id, note);
  const t = tasks.value.find((tk) => tk.agentId === note.agentId);
  if (t && (note.direction === 'relay' || note.direction === 'direct')) t.meta = note.text;
  if (note.direction === 'relay' || note.direction === 'reply' || note.direction === 'direct') {
    mainTurns.value.push({ id: note.id, role: 'assistant', no: mainTurns.value.length + 1, text: note.summary ?? note.text });
  }
}
export function transcript(id: string): ChatTurn[] {
  return [...notes.values()].filter((n) => n.agentId === id).map((n, i) => ({
    id: n.id, no: i + 1,
    role: n.direction === 'reply' || n.direction === 'answer' ? 'assistant' : 'user',
    text: n.text, blocks: [{ kind: 'text', text: n.text }],
  }));
}

export function finishSubagent(agentId: string) {
  const member = members.get(agentId);
  const t = tasks.value.find((tk) => tk.agentId === agentId);
  if (!member || !t || t.state !== 'run') return;
  t.state = 'done';
  t.durationMs = 84000;
  t.completedAt = new Date().toISOString();
  member.status = 'completed';
  member.phase = 'completed';
  syncTaskStore(t);
  deliver({
    id: `done-${agentId}`, agentId, direction: 'reply',
    summary: '定位到原因：登录态 Cookie 未写入，代码未改动',
    text: '查清楚了：验证码校验接口正常，提交也返回成功，但前端没有把登录态 Cookie 写进浏览器，所以刷新后就掉登录。我按你的要求没有改代码。',
  });
  later(900, () => {
    const text = '原因找到了：验证码校验和登录接口都正常，但前端登录成功后没有把登录态 Cookie 写入浏览器，所以一刷新就提示未登录。\n\n按你的要求我没有改代码。需要的话我可以接着修这一处。';
    mainTurns.value.push({ id: 'final-summary', no: mainTurns.value.length + 1, role: 'assistant', text, blocks: [{ kind: 'text', text, final: true }] });
    running.value = false;
  });
}

export const feed: AgentMessages = {
  sessionId: sid, notes, members, drafts: reactive(new Map()),
  send(agentId, text) {
    const target = members.get(agentId);
    if (!target || !canMessage(target) || !text.trim()) return false;
    const id = `direct-${++seq}`;
    deliver({ id, agentId, direction: 'direct', text, summary: brief(text.length > 24 ? `${text.slice(0, 24)}…` : text) });
    later(1200, () => deliver({
      id: `answer-${id}`, agentId, direction: 'answer',
      text: text === extra && agentId === 'login' ? '好，我把验证码过期后点重发的情况也一起测一下。' : '收到，我按这个补充排查。',
    }));
    return true;
  },
};
export function enqueue({ text }: { text: string }) {
  queued.value.push({ id: `queue-${++seq}`, text, attachmentCount: 0 });
}
export function steerQueued(id: string) {
  const index = queued.value.findIndex((q) => q.id === id);
  if (index >= 0) steer(queued.value.splice(index, 1)[0]);
}
export function steer({ text }: { text: string }) {
  const id = `p-${++seq}`;
  const no = mainTurns.value.length + 1;
  const stage = (phase: string) => pendingPromptTurn({ id, role: 'user', promptId: id, sessionId: sid, metadata: { 'kimiWeb.steered': true, 'kimiWeb.steerPhase': phase }, content: [{ type: 'text', text }] } as Parameters<typeof pendingPromptTurn>[0], no, { sessionId: sid });
  mainTurns.value.push(stage('sending'));
  later(250, () => { mainTurns.value[no - 1] = stage('accepted'); });
  later(1200, () => {
    const item = { type: 'user_message', origin: { kind: 'user' }, placement: 'steer', item_id: id, prompt_ids: [id], text, skills: [], attachments: [] };
    const [injected] = conversationToTurns([{ turn_id: id, status: 'running', steps: [], items: [item] }] as unknown as Parameters<typeof conversationToTurns>[0], { sessionId: sid });
    mainTurns.value[no - 1] = { ...injected, no };
  });
  if (text !== correction || options.has('hold')) return;
  later(2400, () => deliver({
    id: `relay-${id}`, agentId: 'login', direction: 'relay',
    text: '范围收窄一下：只查验证码登录这条链路，密码登录先不用看。先定位问题原因，不要修改代码。',
    summary: '只查验证码登录，先定位原因，别改代码',
  }));
  later(3800, () => deliver({
    id: `reply-${id}`, agentId: 'login', direction: 'reply',
    text: '收到。我先跑一遍验证码登录测试，看看提交后卡在哪一步，不会改代码。',
    summary: '先跑验证码登录测试定位问题，不改代码',
  }));
  if (options.get('stage') !== 'running') later(7000, () => finishSubagent('login'));
}
if (options.has('preview') || options.has('stage')) steer({ text: correction });
