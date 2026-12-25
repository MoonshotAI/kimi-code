/** A link the composer writes for `@thread` (app-composer `serializeMention`), or the older `mention://` form. */
const THREAD_LINK = /\[((?:\\.|[^\\[\]])*)\]\((?:kimi-code:\/\/threads\/|mention:\/\/thread\/)[^\s()]+\)/g;

const REFERENCED_THREADS = /\n*<referenced_threads>[\s\S]*?<\/referenced_threads>/g;

/** Turns links to threads into `@Title`; every other link stays as it is. */
export function plainThreadMentions(text: string): string {
  return text.replaceAll(THREAD_LINK, (_link, title: string) => `@${linkTextOf(title)}`);
}

/** What the user wrote, without the thread details the client adds for the coordinator. */
export function userTextWithoutThreadReferences(text: string): string {
  return plainThreadMentions(text.replaceAll(REFERENCED_THREADS, '')).trim();
}

function linkTextOf(escaped: string): string {
  return escaped
    .replaceAll(/\\([\\[\]])/g, '$1')
    .replaceAll('%0A', ' ')
    .replaceAll('%0D', '')
    .replaceAll('%26', '&')
    .replaceAll('%3C', '<')
    .replaceAll('%3E', '>')
    .replaceAll('%25', '%');
}
