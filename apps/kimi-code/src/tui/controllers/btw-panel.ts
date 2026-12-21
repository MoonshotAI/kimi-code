import { isViewportTUI, Spacer, TuiDomScreen } from '@moonshot-ai/pi-tui';
import type {
  Event,
  KimiHarness,
  Session,
  TurnEndedEvent,
} from '@moonshot-ai/kimi-code-sdk';

import { LLM_NOT_SET_MESSAGE, NO_ACTIVE_SESSION_MESSAGE } from '../constant/kimi-tui';
import {
  isBtwWideViewport,
  type BtwDomWorkbench,
  type BtwFocusTarget,
} from '../components/panes/btw-dom-workbench';
import { BtwPanelComponent } from '../components/panes/btw-panel';
import { formatErrorMessage } from '../utils/event-payload';
import { formatHookResultPlain } from '../utils/hook-result-format';
import { extractInlineSkillActivations } from '../utils/inline-skill-tokens';
import { hasUnavailableSessionModel } from '../utils/model-switch';
import { createMarkdownTheme } from '../theme/pi-tui-theme';
import type { InlineSkillActivation, PreparedSkillActivations } from '../types';
import { MEDIA_INGESTION_SUBMIT_WAIT_MS } from '../constant/media';
import type { ImageAttachmentStore } from '../utils/image-attachment-store';
import {
  extractMediaAttachments,
  pendingMediaIngestions,
  type ExtractionResult,
} from '../utils/image-placeholder';
import type { StagingLease, StagingLeaseTracker } from './staging-leases';
import type { TUIState } from '../tui-state';

const BTW_BUSY_NOTICE = 'Wait for /btw to finish before sending another question.';

export interface BtwPanelHost {
  state: TUIState;
  session: Session | undefined;
  readonly harness: KimiHarness;
  readonly skillCommandMap?: ReadonlyMap<string, string>;
  readonly skillVariantPathForCommand?: (commandName: string, tokenStart: number) => string | undefined;
  readonly defaultSkillPathForCommand?: (commandName: string) => string | undefined;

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
  private boundWorkbench: BtwDomWorkbench | undefined;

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
      onPrompt: (prompt, activations) => {
        this.promptAgent(agentId, prompt, panel, activations);
      },
    });
    this.active = { agentId, panel };
    this.panelsByAgentId.set(agentId, panel);
    this.host.state.btwWorkbenchDraft = undefined;

    const workbench = this.domWorkbench();
    if (workbench !== undefined) {
      this.host.state.btwPanelContainer.clear();
      this.host.state.editor.connectedAbove = false;
      const hasQuestion = initialPrompt.trim().length > 0;
      const wide = isBtwWideViewport(
        this.host.state.ui.terminal.columns || 120,
        this.host.state.ui.terminal.rows || 30,
      );
      const initialFocus: BtwFocusTarget = hasQuestion && wide ? 'main' : 'btw';
      if (hasQuestion) {
        panel.submit(initialPrompt, inlineSkillActivations);
      }
      workbench.openPanel(panel, initialFocus);
      return;
    }

    this.mount(panel);
    panel.submit(initialPrompt, inlineSkillActivations);
  }

  isActive(): boolean {
    return this.active !== undefined;
  }

  isDomWorkbenchActive(): boolean {
    return this.active !== undefined && this.domWorkbench() !== undefined;
  }

  syncHostLayout(): void {
    const active = this.active;
    if (active === undefined) return;
    const workbench = this.domWorkbench();
    if (workbench !== undefined) {
      this.host.state.btwPanelContainer.clear();
      this.host.state.editor.connectedAbove = false;
      workbench.openPanel(active.panel, 'main', { preserveTextArea: true });
      workbench.restoreDraft(this.host.state.btwWorkbenchDraft);
      this.host.state.btwWorkbenchDraft = undefined;
      return;
    }
    active.panel.setFullscreen(isViewportTUI(this.host.state.ui));
    this.mount(active.panel);
  }

  clear(): void {
    const active = this.active;
    if (active !== undefined && this.shouldCancelOnUnmount(active.panel)) {
      void this.cancelAgent(active.agentId);
    }
    this.active = undefined;
    this.panelsByAgentId.clear();
    this.host.state.btwPanelContainer.clear();
    this.host.state.editor.connectedAbove = false;
    this.host.state.btwWorkbenchDraft = undefined;
    this.host.state.btwWorkbench?.closePanel();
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
    const workbench = this.domWorkbench();
    if (workbench !== undefined) {
      active.panel.markInterrupted();
      workbench.sync();
      this.host.state.ui.requestRender();
    }
    void this.cancelAgent(active.agentId);
    return true;
  }

  sendUserInput(text: string, inlineSkillActivations?: readonly InlineSkillActivation[]): boolean {
    if (this.host.state.ui instanceof TuiDomScreen) return false;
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
    if (this.host.state.ui instanceof TuiDomScreen) return false;
    const panel = this.active?.panel;
    if (panel === undefined || !panel.scroll(direction)) return false;
    this.host.state.ui.requestRender();
    return true;
  }

  routeEvent(event: Event): boolean {
    if (event.type === 'turn.started') this.staging.handleTurnStarted(event, event.agentId);
    if (event.type === 'turn.ended') this.staging.handleTurnEnded(event, event.agentId);
    const panel = this.panelsByAgentId.get(event.agentId);
    if (panel === undefined) return false;

    switch (event.type) {
      case 'assistant.delta':
        panel.appendAnswer(event.delta);
        this.syncDomAndRender();
        return true;
      case 'thinking.delta':
        panel.appendThinking(event.delta);
        this.syncDomAndRender();
        return true;
      case 'hook.result':
        panel.appendAnswer(formatHookResultPlain(event));
        this.syncDomAndRender();
        return true;
      case 'turn.ended':
        this.cancelledAgentIds.delete(event.agentId);
        if (event.reason === 'completed') {
          panel.markDone();
        } else {
          panel.markFailed(formatBtwTurnEnd(event));
        }
        this.syncDomAndRender();
        return true;
      default:
        return true;
    }
  }

  private domWorkbench(): BtwDomWorkbench | undefined {
    const { ui, btwWorkbench } = this.host.state;
    if (!(ui instanceof TuiDomScreen) || btwWorkbench === undefined) return undefined;
    if (this.boundWorkbench !== btwWorkbench) {
      this.boundWorkbench = btwWorkbench;
      btwWorkbench.setCallbacks({
        onSubmitFollowUp: (prompt) => this.submitDomFollowUp(prompt),
        onInterruptOrClose: () => {
          if (!this.cancelRunning()) {
            this.closeOrCancel();
          }
        },
      });
    }
    return btwWorkbench;
  }

  private submitDomFollowUp(rawText: string): boolean {
    const active = this.active;
    if (active === undefined) return false;
    const trimmed = rawText.trim();
    if (trimmed.length === 0) return false;
    if (hasUnavailableSessionModel(this.host)) return false;
    if (this.host.state.appState.model.trim().length === 0) {
      this.host.showError(LLM_NOT_SET_MESSAGE);
      return false;
    }
    if (active.panel.isRunning() || this.cancelledAgentIds.has(active.agentId)) {
      active.panel.addTransientNotice(BTW_BUSY_NOTICE);
      this.syncDomAndRender();
      return false;
    }
    const { host } = this;
    const skillMap = host.skillCommandMap;
    const activations =
      skillMap !== undefined && skillMap.size > 0
        ? extractInlineSkillActivations(trimmed, skillMap, {
            includeLeading: true,
            skillVariantPathForCommand:
              host.skillVariantPathForCommand === undefined
                ? undefined
                : (commandName, tokenStart) =>
                    host.skillVariantPathForCommand!(commandName, tokenStart),
            defaultSkillPathForCommand:
              host.defaultSkillPathForCommand === undefined
                ? undefined
                : (commandName) => host.defaultSkillPathForCommand!(commandName),
          })
        : undefined;
    active.panel.submit(
      trimmed,
      activations !== undefined && activations.length > 0 ? activations : undefined,
    );
    this.syncDomAndRender();
    return true;
  }

  private syncDomAndRender(): void {
    this.host.state.btwWorkbench?.sync();
    this.host.state.ui.requestRender();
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
    this.host.state.btwWorkbenchDraft = undefined;
    const workbench = this.domWorkbench();
    if (workbench !== undefined && this.active?.panel === panel) {
      this.unregister(panel);
      this.host.state.btwPanelContainer.clear();
      this.host.state.editor.connectedAbove = false;
      workbench.closePanel();
      return;
    }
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
      }
    }
    if (this.active?.panel === panel) this.active = undefined;
  }

  private showBusyNotice(
    active: { readonly panel: BtwPanelComponent },
    input: string,
  ): void {
    this.host.state.editor.setText(input);
    active.panel.addTransientNotice(BTW_BUSY_NOTICE);
    this.host.state.ui.requestRender();
  }

  private promptAgent(
    agentId: string,
    prompt: string,
    panel: BtwPanelComponent,
    inlineSkillActivations?: readonly InlineSkillActivation[],
  ): void {
    const session = this.host.session;
    if (session === undefined) {
      panel.markFailed(NO_ACTIVE_SESSION_MESSAGE);
      this.syncDomAndRender();
      return;
    }
    const send =
      inlineSkillActivations !== undefined && inlineSkillActivations.length > 0
        ? () => this.promptWithSkills(agentId, session, prompt, panel, inlineSkillActivations)
        : () => session.prompt(prompt);
    void this.withInteractiveAgent(agentId, send).catch((error: unknown) => {
      panel.markFailed(`Failed to send /btw prompt: ${formatErrorMessage(error)}`);
      this.syncDomAndRender();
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
        panel.markFailed('Interrupted by user');
        this.syncDomAndRender();
        return;
      }
      if (
        this.host.session !== session ||
        this.panelsByAgentId.get(agentId) !== panel ||
        !panel.isRunning()
      ) return;
      extraction = extractMediaAttachments(prompt, this.imageStore);
      if (!this.host.validateMediaCapabilities(extraction)) {
        throw new Error('Current model does not support this media input.');
      }
      prepared = this.host.prepareSkillActivations(activations);
      const input = extraction.hasMedia ? extraction.parts : prompt;
      if (this.cancelledAgentIds.delete(agentId)) {
        panel.markFailed('Interrupted by user');
        this.syncDomAndRender();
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
          this.staging.releaseMedia([...extraction.imageAttachmentIds, ...extraction.videoAttachmentIds], []);
        }
      }
    }
  }

  private async cancelAgent(agentId: string): Promise<void> {
    const session = this.host.session;
    if (session === undefined) {
      this.cancelledAgentIds.delete(agentId);
      return;
    }
    await this.withInteractiveAgent(agentId, () => session.cancel()).catch((error: unknown) => {
      this.cancelledAgentIds.delete(agentId);
      this.host.showError(`Failed to cancel /btw: ${formatErrorMessage(error)}`);
    });
  }

  private shouldCancelOnUnmount(panel: BtwPanelComponent): boolean {
    return panel.isRunning() || panel.isEmpty();
  }

  private withInteractiveAgent<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    return this.host.harness.withInteractiveAgent(agentId, fn);
  }
}

function formatBtwTurnEnd(event: TurnEndedEvent): string {
  if (event.reason === 'cancelled') {
    return 'Interrupted by user';
  }
  if (event.error?.code === 'provider.filtered') {
    return 'Provider safety policy blocked the response.';
  }
  if (event.error !== undefined) {
    return `[${event.error.code}] ${event.error.message}`;
  }
  if (event.reason === 'blocked') {
    return 'Prompt hook blocked the request.';
  }
  return `BTW turn ended with reason: ${event.reason}`;
}
