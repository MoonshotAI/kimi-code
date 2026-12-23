export class TestkitError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TestkitError';
  }
}

export class WaitTimeoutError extends TestkitError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WaitTimeoutError';
  }
}

export class FakeModelClosedError extends TestkitError {
  constructor() {
    super('The fake model was closed before the awaited event happened');
    this.name = 'FakeModelClosedError';
  }
}

export class KapInvariantError extends TestkitError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super([`The KAP conversation broke ${problems.length} protocol invariant(s) by the end of the test:`, ...problems.map((problem) => `- ${problem}`)].join('\n'));
    this.name = 'KapInvariantError';
    this.problems = problems;
  }
}

export class KapRestartCheckError extends TestkitError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      [
        `The restart check found ${problems.length} problem(s). After a test that passed, it sends each session one more message, restarts the KAP server and sends one more; the request after the restart must extend the one before it:`,
        ...problems.map((problem) => `- ${problem}`),
        'Declare a known difference with kap.expectRestartBreak(reason); call kap.skipRestartCheck(reason) only when the test leaves sessions that cannot take another message.',
      ].join('\n'),
    );
    this.name = 'KapRestartCheckError';
    this.problems = problems;
  }
}

export class KapSchemaError extends TestkitError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super([`The KAP server sent ${problems.length} kind(s) of message that do not match its published schema (/openapi.json, /asyncapi.json):`, ...problems.map((problem) => `- ${problem}`)].join('\n'));
    this.name = 'KapSchemaError';
    this.problems = problems;
  }
}

export class FakeModelVerificationError extends TestkitError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super([`The fake model found ${problems.length} problem(s):`, ...problems.map((problem) => `- ${problem}`)].join('\n'));
    this.name = 'FakeModelVerificationError';
    this.problems = problems;
  }
}
