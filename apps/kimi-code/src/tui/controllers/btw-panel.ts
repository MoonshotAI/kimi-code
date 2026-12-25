import type {
  Event,
  KimiHarness,
  Session,
  TurnEndedEvent,
} from '@moonshot-ai/kimi-code-sdk';
import { Spacer } from '@moonshot-ai/pi-tui';

import { t, type LocalizedText } from '#/tui/i18n';

import { extractKeyArgumentDetail } from '../components/messages/tool-call';
import { chipText } from '../components/messages/tool-renderers/chip';
import {
  BtwPanelComponent,
  type BtwToolCall,
  type BtwToolCallStatus,
} from '../components/panes/btw-panel';
import { NO_ACTIVE_SESSION_MESSAGE } from '../constant/kimi-tui';
import { MEDIA_INGESTION_SUBMIT_WAIT_MS } from '../constant/media';
import { createMarkdownTheme } from '../theme/pi-tui-theme';
import type { TUIState } from '../tui-state';
import type { InlineSkillActivation, PreparedSkillActivations } from '../types';
import {
  appendStreamingArgsPreview,
  argsRecord,
  formatErrorMessage,
  parseStreamingArgs,
  serializeToolResultOutput,
} from '../utils/event-payload';
import { formatHookResultPlain } from '../utils/hook-result-format';
import type { ImageAttachmentStore } from '../utils/image-attachment-store';
import {
  extractMediaAttachments,
  pendingMediaIngestions,
  type ExtractionResult,
} from '../utils/image-placeholder';
import { sessionWorkDir } from '../utils/session-work-dir';
import type { StagingLease, StagingLeaseTracker } from './staging-leases';

const BTW_BUSY_NOTICE: LocalizedText = {
  en: 'Wait for /btw to finish before sending another question.',
  zh: '等 /btw 回答完，再发下一个问题。',
};

interface TrackedBtwToolCall {
  readonly toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  streamingArguments: string;
  chip?: string;
  status: BtwToolCallStatus;
}

export interface BtwPanelHost {
  state: TUIState;
  session: Session | undefined;
  readonly harness: KimiHarness;

  showError(msg: string): void;
  validateMediaCapabilities(extraction: ExtractionResult): boolean;
  prepareSkillActivations(activations: readonly InlineSkillActivation[]): PreparedSkillActivations;
  releaseSkillArgumentMedia(prepared: PreparedSkillActivations): void;
}

export class BtwPanelController {
  private active:
    | {
        readonly agentId: string;
        readonly panel: BtwPanelComponent;
      }
    | undefined;
  private readonly panelsByAgentId = new Map<string, BtwPanelComponent>();
  private readonly cancelledAgentIds = new Set<string>();
  private readonly toolCallsByAgentId = new Map<string, TrackedBtwToolCall[]>();

  constructor(
    private readonly host: BtwPanelHost,
    private readonly imageStore: ImageAttachmentStore,
    private readonly staging: StagingLeaseTracker,
  ) {}

  open(
    agentId: string,
    initialPrompt: string,
    inlineSkillActivations?: readonly InlineSkillActivation[],
  ): void {
    let panel: BtwPanelComponent;
    panel = new BtwPanelComponent({
      markdownTheme: createMarkdownTheme(),
      canUseScrollKeys: () => this.host.state.editor.getText().length === 0,
      terminalRows: () => this.host.state.terminal.rows,
      fullscreen: this.host.state.dockContainer !== undefined,
      onClose: () => {
        this.closeOrCancel();
      },
      onPrompt: (prompt, inlineSkillActivations) => {
        this.promptAgent(agentId, prompt, panel, inlineSkillActivations);
      },
    });
    this.active = { agentId, panel };
    this.panelsByAgentId.set(agentId, panel);
    this.mount(panel);
    panel.submit(initialPrompt, inlineSkillActivations);
  }

  isActive(): boolean {
    return this.active !== undefined;
  }

  clear(): void {
    const active = this.active;
    if (active !== undefined && this.shouldCancelOnUnmount(active.panel)) {
      void this.cancelAgent(active.agentId);
    }
    this.active = undefined;
    this.panelsByAgentId.clear();
    this.cancelledAgentIds.clear();
    this.toolCallsByAgentId.clear();
    this.host.state.btwPanelContainer.clear();
    this.host.state.editor.connectedAbove = false;
  }

  closeOrCancel(): boolean {
    const active = this.active;
    if (active === undefined) return false;
    const shouldCancel = this.shouldCancelOnUnmount(active.panel);
    this.close(active.panel);
    if (shouldCancel) {
      void this.cancelAgent(active.agentId);
    }
    return true;
  }

  cancelRunning(): boolean {
    const active = this.active;
    if (active === undefined || !active.panel.isRunning()) return false;
    this.cancelledAgentIds.add(active.agentId);
    void this.cancelAgent(active.agentId);
    return true;
  }

  sendUserInput(text: string, inlineSkillActivations?: readonly InlineSkillActivation[]): boolean {
    const active = this.active;
    if (active === undefined) return false;
    if (active.panel.isRunning()) {
      this.showBusyNotice(active, text);
      return true;
    }
    active.panel.submit(text, inlineSkillActivations);
    this.host.state.ui.setFocus(this.host.state.editor);
    this.host.state.ui.requestRender();
    return true;
  }

  scroll(direction: 'up' | 'down'): boolean {
    const panel = this.active?.panel;
    if (panel === undefined || !panel.scroll(direction)) return false;
    this.host.state.ui.requestRender();
    return true;
  }

  getToolCalls(agentId?: string): readonly BtwToolCall[] {
    const targetId = agentId ?? this.active?.agentId;
    if (targetId === undefined) return [];
    const tracked = this.toolCallsByAgentId.get(targetId);
    if (tracked === undefined || tracked.length === 0) return [];
    return this.projectToolCalls(tracked);
  }

  routeEvent(event: Event): boolean {
    if (event.type === 'turn.started') this.staging.handleTurnStarted(event, event.agentId);
    if (event.type === 'turn.ended') this.staging.handleTurnEnded(event, event.agentId);
    const panel = this.panelsByAgentId.get(event.agentId);
    if (panel === undefined) return false;

    switch (event.type) {
      case 'turn.started':
        this.toolCallsByAgentId.set(event.agentId, []);
        return true;
      case 'tool.call.delta':
        this.handleToolCallDelta(
          event.agentId,
          panel,
          event.toolCallId,
          event.name,
          event.argumentsPart,
        );
        this.host.state.ui.requestRender();
        return true;
      case 'tool.call.started':
        this.handleToolCallStarted(
          event.agentId,
          panel,
          event.toolCallId,
          event.name,
          event.args,
        );
        this.host.state.ui.requestRender();
        return true;
      case 'tool.result':
        this.handleToolResult(
          event.agentId,
          panel,
          event.toolCallId,
          event.output,
          event.isError === true,
        );
        this.host.state.ui.requestRender();
        return true;
      case 'assistant.delta':
        panel.appendAnswer(event.delta);
        this.host.state.ui.requestRender();
        return true;
      case 'thinking.delta':
        panel.appendThinking(event.delta);
        this.host.state.ui.requestRender();
        return true;
      case 'hook.result':
        panel.appendAnswer(formatHookResultPlain(event));
        this.host.state.ui.requestRender();
        return true;
      case 'turn.ended':
        this.cancelledAgentIds.delete(event.agentId);
        this.settleTrackedToolCalls(
          event.agentId,
          panel,
          event.reason === 'completed' ? 'done' : 'error',
        );
        if (event.reason === 'completed') {
          panel.markDone();
        } else {
          panel.markFailed(formatBtwTurnEnd(event));
        }
        this.host.state.ui.requestRender();
        return true;
      default:
        return true;
    }
  }

  private mount(panel: BtwPanelComponent): void {
    this.host.state.btwPanelContainer.clear();
    this.host.state.btwPanelContainer.addChild(new Spacer(1));
    this.host.state.btwPanelContainer.addChild(panel);
    this.host.state.editor.connectedAbove = true;
    this.host.state.ui.setFocus(this.host.state.editor);
    this.host.state.ui.requestRender();
  }

  private close(panel: BtwPanelComponent): void {
    if (!this.host.state.btwPanelContainer.children.includes(panel)) return;
    this.unregister(panel);
    this.host.state.btwPanelContainer.clear();
    this.host.state.editor.connectedAbove = false;
    this.host.state.ui.setFocus(this.host.state.editor);
    this.host.state.ui.requestRender(true);
  }

  private unregister(panel: BtwPanelComponent): void {
    for (const [agentId, candidate] of this.panelsByAgentId) {
      if (candidate === panel) {
        this.panelsByAgentId.delete(agentId);
        this.cancelledAgentIds.delete(agentId);
        this.toolCallsByAgentId.delete(agentId);
      }
    }
    if (this.active?.panel === panel) this.active = undefined;
  }

  private showBusyNotice(
    active: { readonly panel: BtwPanelComponent },
    input: string,
  ): void {
    this.host.state.editor.setText(input);
    active.panel.addTransientNotice(t(BTW_BUSY_NOTICE));
    this.host.state.ui.requestRender();
  }

  private promptAgent(
    agentId: string,
    prompt: string,
    panel: BtwPanelComponent,
    inlineSkillActivations?: readonly InlineSkillActivation[],
  ): void {
    this.toolCallsByAgentId.set(agentId, []);
    const session = this.host.session;
    if (session === undefined) {
      panel.markFailed(t(NO_ACTIVE_SESSION_MESSAGE));
      this.host.state.ui.requestRender();
      return;
    }
    const send =
      inlineSkillActivations !== undefined && inlineSkillActivations.length > 0
        ? () => this.promptWithSkills(agentId, session, prompt, panel, inlineSkillActivations)
        : () => session.prompt(prompt);
    void this.withInteractiveAgent(agentId, send).catch((error: unknown) => {
      panel.markFailed(
        t({
          en: `Failed to send /btw prompt: ${formatErrorMessage(error)}`,
          zh: `发送 /btw 提问失败：${formatErrorMessage(error)}`,
        }),
      );
      this.host.state.ui.requestRender();
    });
  }

  private async promptWithSkills(
    agentId: string,
    session: Session,
    prompt: string,
    panel: BtwPanelComponent,
    activations: readonly InlineSkillActivation[],
  ): Promise<void> {
    let extraction: ExtractionResult | undefined;
    let prepared: PreparedSkillActivations | undefined;
    let lease: StagingLease | undefined;
    try {
      const ingestionWait = pendingMediaIngestions(
        prompt, this.imageStore, MEDIA_INGESTION_SUBMIT_WAIT_MS,
      );
      if (ingestionWait !== undefined) await ingestionWait;
      if (this.cancelledAgentIds.delete(agentId)) {
        panel.markFailed(t({ en: 'Interrupted by user', zh: '已手动中断' }));
        return;
      }
      if (
        this.host.session !== session ||
        this.panelsByAgentId.get(agentId) !== panel ||
        !panel.isRunning()
      ) return;
      extraction = extractMediaAttachments(prompt, this.imageStore);
      if (!this.host.validateMediaCapabilities(extraction)) {
        throw new Error(
          t({
            en: 'Current model does not support this media input.',
            zh: '当前模型不支持这类媒体输入。',
          }),
        );
      }
      prepared = this.host.prepareSkillActivations(activations);
      const input = extraction.hasMedia ? extraction.parts : prompt;
      if (this.cancelledAgentIds.delete(agentId)) {
        panel.markFailed(t({ en: 'Interrupted by user', zh: '已手动中断' }));
        return;
      }
      if (this.host.session !== session || this.panelsByAgentId.get(agentId) !== panel || !panel.isRunning()) return;
      lease = this.staging.create(
        [
          ...new Set([...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds]),
          ...prepared.mediaAttachmentIds,
        ],
        prepared.stagingPaths,
        'user',
        undefined,
        agentId,
      );
      const request = session.promptWithSkills(input, prepared.skills);
      this.staging.trackDispatch(lease, request, () => {});
      await request;
    } finally {
      if (lease === undefined) {
        if (prepared !== undefined) this.host.releaseSkillArgumentMedia(prepared);
        if (extraction !== undefined) {
          this.staging.releaseRecalled([...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds]);
        }
      }
    }
  }

  private async cancelAgent(agentId: string): Promise<void> {
    const session = this.host.session;
    if (session === undefined) return;
    await this.withInteractiveAgent(agentId, () => session.cancel()).catch((error: unknown) => {
      this.host.showError(
        t({
          en: `Failed to cancel /btw: ${formatErrorMessage(error)}`,
          zh: `取消 /btw 失败：${formatErrorMessage(error)}`,
        }),
      );
    });
  }

  private shouldCancelOnUnmount(panel: BtwPanelComponent): boolean {
    return panel.isRunning() || panel.isEmpty();
  }

  private withInteractiveAgent<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    return this.host.harness.withInteractiveAgent(agentId, fn);
  }

  private getOrCreateTrackedCalls(agentId: string): TrackedBtwToolCall[] {
    let calls = this.toolCallsByAgentId.get(agentId);
    if (calls === undefined) {
      calls = [];
      this.toolCallsByAgentId.set(agentId, calls);
    }
    return calls;
  }

  private handleToolCallDelta(
    agentId: string,
    panel: BtwPanelComponent,
    toolCallId: string,
    name: string | undefined,
    argumentsPart: string | null | undefined,
  ): void {
    const calls = this.getOrCreateTrackedCalls(agentId);
    let call = calls.find((item) => item.toolCallId === toolCallId);
    if (call === undefined) {
      call = {
        toolCallId,
        toolName: name ?? '',
        args: {},
        streamingArguments: '',
        status: 'running',
      };
      calls.push(call);
    } else if (call.toolName.length === 0 && name !== undefined) {
      call.toolName = name;
    }
    call.streamingArguments = appendStreamingArgsPreview(call.streamingArguments, argumentsPart);
    const parsed = parseStreamingArgs(call.streamingArguments);
    if (Object.keys(parsed).length > 0) {
      call.args = parsed;
    }
    panel.setToolCalls(this.projectToolCalls(calls));
  }

  private handleToolCallStarted(
    agentId: string,
    panel: BtwPanelComponent,
    toolCallId: string,
    name: string,
    rawArgs: unknown,
  ): void {
    const calls = this.getOrCreateTrackedCalls(agentId);
    const args = argsRecord(rawArgs);
    const existing = calls.find((item) => item.toolCallId === toolCallId);
    if (existing === undefined) {
      calls.push({
        toolCallId,
        toolName: name,
        args,
        streamingArguments: '',
        status: 'running',
      });
    } else {
      existing.toolName = name;
      existing.args = args;
      existing.streamingArguments = '';
    }
    panel.setToolCalls(this.projectToolCalls(calls));
  }

  private handleToolResult(
    agentId: string,
    panel: BtwPanelComponent,
    toolCallId: string,
    output: unknown,
    isError: boolean,
  ): void {
    const calls = this.toolCallsByAgentId.get(agentId);
    const call = calls?.find((item) => item.toolCallId === toolCallId);
    if (calls === undefined || call === undefined) return;
    call.status = isError ? 'error' : 'done';
    call.streamingArguments = '';
    const outputText = serializeToolResultOutput(output);
    if (isError) {
      call.chip = summarizeBtwToolError(outputText);
    } else {
      const chip = chipText(
        { id: call.toolCallId, name: call.toolName, args: call.args },
        { tool_call_id: call.toolCallId, output: outputText, is_error: false },
      );
      call.chip = chip.length > 0 ? chip : undefined;
    }
    panel.setToolCalls(this.projectToolCalls(calls));
  }

  private settleTrackedToolCalls(
    agentId: string,
    panel: BtwPanelComponent,
    terminalStatus: 'done' | 'error',
  ): void {
    const calls = this.toolCallsByAgentId.get(agentId);
    if (calls === undefined || calls.length === 0) return;
    let changed = false;
    for (const call of calls) {
      if (call.status === 'running') {
        call.status = terminalStatus;
        call.streamingArguments = '';
        changed = true;
      }
    }
    if (changed) {
      panel.setToolCalls(this.projectToolCalls(calls));
    }
  }

  private projectToolCalls(calls: readonly TrackedBtwToolCall[]): BtwToolCall[] {
    const workspaceDir = this.workspaceDir();
    return calls.map((call) => {
      const formatted = formatBtwToolSummary(call.toolName, call.args, workspaceDir);
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        summary: formatted?.summary,
        summaryKeep: formatted?.summaryKeep,
        chip: call.chip,
        status: call.status,
      };
    });
  }

  private workspaceDir(): string | undefined {
    const appState = this.host.state.appState as Partial<TUIState['appState']> | undefined;
    if (appState === undefined || typeof appState.workDir !== 'string') return undefined;
    return sessionWorkDir({ workDir: appState.workDir, environment: appState.environment });
  }
}

function formatBtwToolSummary(
  toolName: string,
  args: Record<string, unknown>,
  workspaceDir: string | undefined,
): { readonly summary: string; readonly summaryKeep: 'head' | 'tail' } | undefined {
  if (toolName === 'Grep' || toolName === 'Glob') {
    const rawPattern = args['pattern'];
    if (typeof rawPattern !== 'string' || rawPattern.length === 0) return undefined;
    const firstLine = rawPattern.split('\n')[0] ?? rawPattern;
    let summary = `"${firstLine}"`;
    const rawPath = args['path'];
    if (typeof rawPath === 'string' && rawPath.length > 0) {
      const relPath =
        extractKeyArgumentDetail('Read', { path: rawPath }, workspaceDir)?.text ?? rawPath;
      summary += t({ en: ` in ${relPath}`, zh: ` 在 ${relPath} 中` });
    }
    return { summary, summaryKeep: 'head' };
  }
  const detail = extractKeyArgumentDetail(toolName, args, workspaceDir);
  if (detail === null) return undefined;
  return { summary: detail.text, summaryKeep: detail.keep };
}

function summarizeBtwToolError(output: string): string {
  if (/only the read-only tools/i.test(output)) {
    return t({ en: 'tool disabled', zh: '工具已停用' });
  }
  const firstMeaningful = output
    .replaceAll(/<\/?system>/gi, '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !/^error:\s*tool execution failed\.?$/i.test(line));
  if (firstMeaningful === undefined) return t({ en: 'failed', zh: '失败' });
  const concise = firstMeaningful.replace(/^error:\s*/i, '').trim();
  if (concise.length === 0) return t({ en: 'failed', zh: '失败' });
  return concise.length <= 36 ? concise : `${concise.slice(0, 35)}…`;
}

function formatBtwTurnEnd(event: TurnEndedEvent): string {
  if (event.reason === 'cancelled') {
    return t({ en: 'Interrupted by user', zh: '已手动中断' });
  }
  if (event.error?.code === 'provider.filtered') {
    return t({
      en: 'Provider safety policy blocked the response.',
      zh: '供应商的安全策略拦截了回复。',
    });
  }
  if (event.error !== undefined) {
    return `[${event.error.code}] ${event.error.message}`;
  }
  if (event.reason === 'blocked') {
    return t({ en: 'Prompt hook blocked the request.', zh: '提示词 Hook 拦截了请求。' });
  }
  return t({
    en: `BTW turn ended with reason: ${event.reason}`,
    zh: `/btw 已结束，原因：${event.reason}`,
  });
}
