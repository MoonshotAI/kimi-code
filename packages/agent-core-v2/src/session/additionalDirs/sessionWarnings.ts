export interface SessionWarningMessages {
  readonly agentsMd: string | undefined;
  readonly missingDirs: SessionWarningEntry | undefined;
  readonly managedFallbacks: readonly string[];
}

export interface MissingDirectoryDetails {
  readonly project_paths: string[];
  readonly session_paths: string[];
}

export interface SessionWarningEntry {
  readonly code: string;
  readonly message: string;
  readonly severity: 'warning';
  readonly details?: MissingDirectoryDetails;
}

export function sessionWarnings(messages: SessionWarningMessages): SessionWarningEntry[] {
  const entry = (code: string, message: string | undefined): SessionWarningEntry[] =>
    message === undefined ? [] : [{ code, message, severity: 'warning' }];
  return [
    ...entry('agents-md-oversized', messages.agentsMd),
    ...(messages.missingDirs === undefined ? [] : [messages.missingDirs]),
    ...messages.managedFallbacks.flatMap((message) => entry('managed-policy-fallback', message)),
  ];
}
