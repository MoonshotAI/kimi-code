export interface SessionWarningMessages {
  readonly agentsMd: string | undefined;
  readonly missingDirs: string | undefined;
  readonly managedFallbacks: readonly string[];
}

export interface SessionWarningEntry {
  readonly code: string;
  readonly message: string;
  readonly severity: 'warning';
}

export function sessionWarnings(messages: SessionWarningMessages): SessionWarningEntry[] {
  const entry = (code: string, message: string | undefined): SessionWarningEntry[] =>
    message === undefined ? [] : [{ code, message, severity: 'warning' }];
  return [
    ...entry('agents-md-oversized', messages.agentsMd),
    ...entry('additional-dirs-missing', messages.missingDirs),
    ...messages.managedFallbacks.flatMap((message) => entry('managed-policy-fallback', message)),
  ];
}
