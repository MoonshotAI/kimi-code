import { sendFlowHost } from './sendFlowHost';
import { useComposerCommands, type CommandPayload } from './useComposerCommands';
import { usePromptSubmission, type SteerPayload, type SubmitPayload } from './usePromptSubmission';

export interface MainComposerEventsOptions {
  onDispatch: () => void;
}

function landsInTranscript({ cmd, delivery }: CommandPayload): boolean {
  return delivery !== undefined || cmd === '/compact' || cmd.startsWith('/compact ');
}

export function useMainComposerEvents({ onDispatch }: MainComposerEventsOptions) {
  const { submit, steer, steerQueuedPrompt } = usePromptSubmission();
  const { runCommand } = useComposerCommands();
  return {
    submit: (payload: SubmitPayload) => {
      onDispatch();
      return submit(payload);
    },
    steer: (payload: SteerPayload) => {
      onDispatch();
      return steer(payload);
    },
    steerQueued: (promptId: string) => steerQueuedPrompt(promptId),
    command: (payload: CommandPayload) => {
      if (landsInTranscript(payload)) onDispatch();
      return runCommand(payload);
    },
    login: () => sendFlowHost().openLogin(),
    configureModel: () => sendFlowHost().openProviderSettings(),
  };
}
