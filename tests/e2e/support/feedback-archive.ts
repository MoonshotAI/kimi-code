import { unzipSync } from 'fflate';

export function feedbackArchive(bytes: Uint8Array | undefined) {
  if (!bytes) throw new Error('The feedback upload is missing.');
  const entries = unzipSync(bytes);
  const decoder = new TextDecoder();
  const manifest = entries['manifest.json'];
  const wire = entries['agents/main/wire.jsonl'];
  if (!manifest || !wire?.length) throw new Error('Expected a manifest and a non-empty main conversation in the feedback archive.');
  const { sessionId } = JSON.parse(decoder.decode(manifest)) as { sessionId?: unknown };
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('The feedback archive has no session ID.');
  const messages = decoder.decode(wire);
  return {
    id: sessionId,
    hasWireText: (text: string) => messages.includes(text),
    filesContaining: (text: string) => Object.entries(entries).filter(([, data]) => Buffer.from(data).includes(text)).map(([path]) => path),
  };
}
