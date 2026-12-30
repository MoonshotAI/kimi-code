import type { ModelRequest } from '@moonshot-ai/testkit/model';

/** The tools the model can use from this request on: those it is given, and those it was told to load with `select_tools` first. */
export function usableTools(request: ModelRequest): string[] {
  const loadable = new Set<string>();
  for (const { text } of request.view.messages) {
    for (const [, change, names] of text.matchAll(/<tools_(added|removed)>\n([^<]*)\n<\/tools_\1>/g)) {
      for (const name of names!.split('\n')) {
        if (change === 'added') loadable.add(name);
        else loadable.delete(name);
      }
    }
  }
  return [...new Set([...request.tools, ...loadable])];
}
