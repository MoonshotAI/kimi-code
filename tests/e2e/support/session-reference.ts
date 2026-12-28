export function referencedSession(texts: readonly string[], title: string, comment: string): string {
  const [text] = texts;
  if (texts.length !== 1 || !text) throw new Error('Expected only the new user message with its reference.');
  const [visible, details, ...extra] = text.split('<referenced_sessions>');
  const links = [...(visible ?? '').matchAll(/\[([^\]]+)\]\(kimi-code:\/\/sessions\/([^)]+)\)/gu)];
  if (links.length !== 1 || links[0]!.index !== 0 || links[0]![1] !== title || visible?.slice(links[0]![0].length).trim() !== comment || extra.length > 0) {
    throw new Error('Expected one session link with the selected title followed by the comment.');
  }
  const id = links[0]![2]!;
  const target = /^\s*<session id="([^"]+)" title="([^"]+)" log="([^"]+)" \/>\s*<\/referenced_sessions>\s*$/u.exec(details ?? '');
  if (!target || target[1] !== id || target[2] !== title || !target[3]?.endsWith(`/${id}/agents/main/wire.jsonl`)) {
    throw new Error('The session link, model reference and conversation log do not identify the same session.');
  }
  return id;
}
