import { TestkitError } from '#/errors';

export class RequestLog<E extends string, R extends { readonly endpoint: E }> {
  private readonly records: R[] = [];
  private readonly recordedProblems: string[] = [];

  get size(): number {
    return this.records.length;
  }

  add(record: R): void {
    this.records.push(record);
  }

  requests(endpoint?: E): readonly R[] {
    return endpoint === undefined ? [...this.records] : this.records.filter((record) => record.endpoint === endpoint);
  }

  problem(message: string): void {
    this.recordedProblems.push(message);
  }

  problems(): readonly string[] {
    return [...this.recordedProblems];
  }

  clear(): void {
    this.records.length = 0;
    this.recordedProblems.length = 0;
  }

  verify(subject: string, unfinished: readonly string[]): void {
    const problems = [...this.recordedProblems, ...unfinished];
    if (problems.length > 0) throw new TestkitError(`${subject} found ${String(problems.length)} problem(s):\n- ${problems.join('\n- ')}`);
  }
}

export function unusedReplies(count: number, kind: string, outcome = 'requested'): readonly string[] {
  if (count === 0) return [];
  return [`${String(count)} scripted ${kind} repl${count === 1 ? 'y was' : 'ies were'} never ${outcome}`];
}
