export type ProjectThreadReportStatus = 'working' | 'waiting_on_you' | 'idle' | 'done';

export interface ProjectThreadTurnReport {
  readonly title: string;
  readonly threadId: string;
  readonly status: ProjectThreadReportStatus;
  readonly rest: string;
}

const HEADLINE = /^Thread "(.*)" \(([^\s()]+)\) finished its turn \(status: (working|waiting_on_you|idle|done)\)\.$/;

export function parseProjectThreadTurnReport(
  body: string,
  fromAgentId: string | undefined,
): ProjectThreadTurnReport | undefined {
  const newline = body.indexOf('\n');
  const headline = newline === -1 ? body : body.slice(0, newline);
  const match = HEADLINE.exec(headline);
  if (match === null) return undefined;
  const [, title, threadId, status] = match;
  if (title === undefined || threadId === undefined || status === undefined) return undefined;
  if (fromAgentId !== undefined && fromAgentId !== '' && fromAgentId !== threadId) return undefined;
  return {
    title,
    threadId,
    status: status as ProjectThreadReportStatus,
    rest: newline === -1 ? '' : body.slice(newline + 1).trim(),
  };
}
