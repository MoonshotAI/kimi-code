import { nextTick } from 'vue';
import { composerAttachmentStore } from '../lib/composerAttachmentStore';
import { discardStashedEditorState } from '../../editor/runtime';
import { beginFirstPrompt, settleFirstPrompt, whenFirstDraftSettles, type FirstPrompt } from '../lib/firstPromptDrafts';
import { promptStore } from '../stores/prompt';
import { sendFlowHost, type SendFlowHost } from './sendFlowHost';
import { useActiveSession } from './useActiveSession';
import { usePromptPipeline } from './usePromptPipeline';
import { useSendDrafts, type SendDraft, type SendDrafts } from './useSendDrafts';
import { useSendGates, type SendGates } from './useSendGates';
import { useWorkspaceViews } from './useWorkspaceViews';

export interface SteerPayload extends SendDraft {
  editText?: string;
  skills?: { name: string; path?: string; args?: string }[];
}

export interface SubmitPayload extends SteerPayload {
  forceQueue?: boolean;
}

export interface PromptSubmissionDeps {
  host: () => Pick<SendFlowHost, 'openWorkspaceDialog' | 'holdSubmitForWorkspace' | 'dropHeldSubmit'>;
  drafts: SendDrafts;
  gates: Pick<SendGates, 'passChatGate' | 'passAuthGate' | 'confirmAddWorkspace'>;
  pipeline: Pick<
    ReturnType<typeof usePromptPipeline>,
    | 'createPromptEnvelope'
    | 'startSessionAndSendPrompt'
    | 'sendPrompt'
    | 'wouldEnqueuePrompt'
    | 'wouldSteerPrompt'
    | 'steerPrompt'
    | 'steerQueued'
    | 'continueSession'
  >;
}

export function createPromptSubmission({ host, drafts, gates, pipeline }: PromptSubmissionDeps) {
  const { activeSessionId } = useActiveSession();
  const { activeWorkspaceId } = useWorkspaceViews();
  let dispatchInFlight = 0;
  let dispatchSequence = 0;

  function releaseDispatch(owner: number): void {
    if (dispatchInFlight === owner) dispatchInFlight = 0;
  }

  async function withDispatchLock(dispatch: (release: () => void) => Promise<void>): Promise<void> {
    if (dispatchInFlight !== 0) return;
    dispatchSequence += 1;
    const owner = dispatchSequence;
    dispatchInFlight = owner;
    try {
      await dispatch(() => releaseDispatch(owner));
    } finally {
      releaseDispatch(owner);
    }
  }

  async function dispatchSteer(payload: SteerPayload, release: () => void): Promise<void> {
    const generation = drafts.nextGeneration();
    const gateSid = activeSessionId.value;
    if (!(await gates.passChatGate()) || activeSessionId.value !== gateSid) {
      drafts.restoreUnsent(generation, gateSid, payload);
      return;
    }
    const prompt = pipeline.createPromptEnvelope({
      text: payload.text,
      attachments: payload.attachments,
      skills: payload.skills,
      snapshot: payload.snapshot,
    });
    release();
    drafts.clearAfterDispatch(payload.snapshot);
    const outcome = await pipeline.steerPrompt(prompt, payload.editText ?? payload.restoreText);
    if (outcome === 'rejected' || outcome === 'stopped') drafts.restoreUnsent(generation, gateSid, payload);
  }

  async function submitFirst(workspace: string, payload: SubmitPayload, prompt: ReturnType<typeof pipeline.createPromptEnvelope>) {
    const first = beginFirstPrompt(workspace, promptStore().draftEntryNonce, {
      text: payload.restoreText ?? payload.text, snapshot: prompt.snapshot,
    });
    if (!first) return;
    let outcome: Exclude<FirstPrompt['status'], 'pending'> = 'unknown';
    try {
      drafts.clearAfterDispatch(payload.snapshot);
      const result = await pipeline.startSessionAndSendPrompt(workspace, prompt, first);
      if (result.unconfirmed) return;
      outcome = result.promptRejected || result.promptStopped || !result.sessionId ? 'failed' : 'accepted';
    } finally {
      await whenFirstDraftSettles(first);
      settleFirstPrompt(first, outcome);
      await nextTick();
      discardStashedEditorState(first.id);
      composerAttachmentStore.clear(first.id);
    }
  }

  async function dispatchSubmit(payload: SubmitPayload, release: () => void): Promise<void> {
    const gateSid = activeSessionId.value;
    const gateWsId = activeWorkspaceId.value;
    if (!(await gates.passAuthGate(payload))) return;
    if (activeSessionId.value !== gateSid || activeWorkspaceId.value !== gateWsId) {
      drafts.restoreAtOrigin(gateSid, payload);
      return;
    }
    const prompt = pipeline.createPromptEnvelope({
      text: payload.text,
      attachments: payload.attachments,
      skills: payload.skills,
      snapshot: payload.snapshot,
    });
    const generation =
      payload.forceQueue || (pipeline.wouldEnqueuePrompt() && !pipeline.wouldSteerPrompt())
        ? drafts.currentGeneration()
        : drafts.nextGeneration();
    if (!gateSid && gateWsId) {
      release();
      await submitFirst(gateWsId, payload, prompt);
      return;
    }
    if (!gateSid) {
      host().holdSubmitForWorkspace({
        prompt,
        restoreText: payload.restoreText,
        editText: payload.editText,
        restoreEntries: payload.restoreEntries,
      });
      if (await gates.confirmAddWorkspace()) host().openWorkspaceDialog();
      else host().dropHeldSubmit();
      return;
    }
    release();
    drafts.clearAfterDispatch(payload.snapshot);
    const outcome = await pipeline.sendPrompt(
      prompt,
      payload.editText ?? payload.restoreText,
      { recoverConflicts: true, forceQueue: payload.forceQueue },
    );
    if (outcome === 'rejected' || outcome === 'stopped') drafts.restoreUnsent(generation, gateSid, payload);
  }

  function submit(payload: SubmitPayload): Promise<void> {
    return withDispatchLock((release) => dispatchSubmit(payload, release));
  }

  function steer(payload: SteerPayload): Promise<void> {
    return withDispatchLock((release) => dispatchSteer(payload, release));
  }

  async function steerQueuedPrompt(promptId: string): Promise<void> {
    const gateSid = activeSessionId.value;
    if (!(await gates.passChatGate())) return;
    if (activeSessionId.value !== gateSid) return;
    drafts.nextGeneration();
    void pipeline.steerQueued(promptId);
  }

  async function continueActiveSession(): Promise<void> {
    const gateSid = activeSessionId.value;
    if (!gateSid) return;
    if (!(await gates.passChatGate())) return;
    if (activeSessionId.value !== gateSid) return;
    drafts.nextGeneration();
    await pipeline.continueSession(gateSid);
  }

  return { submit, steer, steerQueuedPrompt, continueActiveSession };
}

let sharedSubmission: ReturnType<typeof createPromptSubmission> | undefined;

export function usePromptSubmission() {
  sharedSubmission ??= createPromptSubmission({
    host: sendFlowHost,
    drafts: useSendDrafts(),
    gates: useSendGates(),
    pipeline: usePromptPipeline(),
  });
  return sharedSubmission;
}
