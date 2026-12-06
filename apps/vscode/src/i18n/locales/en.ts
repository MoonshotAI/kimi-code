export default {
  auth: {
    switchWorkspace: {
      busy: 'Finish or stop the active response before switching workspaces.',
      notLoggedIn: 'Not logged in to Kimi Code.',
    },
  },
  runtime: {
    closed: 'Kimi runtime is closed.',
    sessionWorkDirMismatch: 'The selected session belongs to a different working directory.',
  },
  turn: {
    endedWithReason: 'Turn ended with reason: {{reason}}',
  },
} as const;
