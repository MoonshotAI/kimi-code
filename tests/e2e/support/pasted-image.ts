import { withoutReminders, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import { PNG } from 'pngjs';

import type { PictureColor } from './verbs';

export interface PastedImage {
  readonly source: Uint8Array;
  readonly firstRequest: number;
  readonly steerText?: string;
  requestCountAtIdle?: number;
}

type History = ModelRequest['view']['messages'];
type Attempt = { readonly state: ModelRequest['state']; readonly view: { readonly messages: History } };

function lastReply(history: History): number {
  return history.findLastIndex(message => message.role === 'assistant');
}

function userPartsSinceReply(history: History) {
  return history.slice(lastReply(history) + 1)
    .filter(message => message.role === 'user')
    .flatMap(message => message.parts);
}

function inputText(request: Attempt): string[] {
  return userPartsSinceReply(request.view.messages)
    .flatMap(part => part.type === 'text' ? [withoutReminders(part.text)] : [])
    .filter(Boolean);
}

function repeatedInput(previous: Attempt | undefined, request: Attempt, texts: readonly string[]): number {
  if (previous?.state !== 'aborted' || lastReply(previous.view.messages) !== lastReply(request.view.messages)) return 0;
  const before = inputText(previous);
  return before.every((text, i) => texts[i] === text) ? before.length : 0;
}

export function pastesByRequest(pastes: readonly PastedImage[], requests: readonly Attempt[]) {
  const batches = new Map<number, Uint8Array[]>();
  let next = 0;
  let unanswered: PastedImage[] = [];
  for (let i = pastes[0]?.firstRequest ?? requests.length; i < requests.length; i++) {
    const afterIdle = unanswered.some(paste => paste.requestCountAtIdle === i);
    if (next === pastes.length && (afterIdle || unanswered.length === 0)) break;
    const request = requests[i]!;
    const texts = inputText(request);
    let cursor = afterIdle ? 0 : repeatedInput(requests[i - 1], request, texts);
    if (!cursor) unanswered = [];
    const start = next;
    while (next < pastes.length) {
      const paste = pastes[next]!;
      const { firstRequest, steerText, requestCountAtIdle } = paste;
      if (i < firstRequest || i >= (requestCountAtIdle ?? requests.length)) break;
      if (steerText !== undefined) {
        const at = texts.findIndex((text, j) => j >= cursor && (text === steerText || text.startsWith(steerText + ' <image ')));
        if (at < 0) break;
        cursor = at + 1;
      } else if (next === start) {
        unanswered = [];
      }
      unanswered.push(paste);
      next++;
    }
    if (unanswered.length) batches.set(i, unanswered.map(paste => paste.source));
  }
  return { batches, unmatched: pastes[next] };
}

export async function checkPastedImages(expected: readonly Uint8Array[], history: History | undefined, model: Pick<FakeModel, 'uploads'>): Promise<void> {
  if (!history) throw new Error('The pasted image never reached the model.');
  const images = userPartsSinceReply(history).filter(part => part.type === 'image');
  if (images.length !== expected.length) {
    const wanted = expected.length === 1 ? 'one image' : `${expected.length} images`;
    throw new Error(`Expected ${wanted} in the new user input, received ${images.length}.`);
  }
  for (const [index, source] of expected.entries()) {
    await checkPixels(source, images[index]!.url, model, index + 1);
  }
}

async function checkPixels(expected: Uint8Array, url: string, model: Pick<FakeModel, 'uploads'>, position: number): Promise<void> {
  const data = /^data:image\/png;base64,(.+)$/u.exec(url);
  const upload = data ? undefined : model.uploads().find(item => url === `ms://${item.id}`);
  const bytes = data ? Buffer.from(data[1]!, 'base64') : upload?.state === 'stored' ? await upload.fileBytes() : undefined;
  if (!bytes) throw new Error('The model did not receive a PNG or a reference to a completed upload.');
  const source = PNG.sync.read(Buffer.from(expected));
  const actual = PNG.sync.read(Buffer.from(bytes));
  if (source.width !== actual.width || source.height !== actual.height || !source.data.equals(actual.data)) {
    throw new Error(`The pixels of image ${position} delivered to the model differ from the copied PNG.`);
  }
}

const COLOR_PROFILE_SHIFT = 70;

export function mostlyColored(screenshot: Uint8Array, color: PictureColor): boolean {
  const { data, width, height } = PNG.sync.read(Buffer.from(screenshot));
  let matching = 0;
  for (let at = 0; at < data.length; at += 4) {
    if (color.every((wanted, channel) => Math.abs(wanted - data[at + channel]!) <= COLOR_PROFILE_SHIFT)) matching += 1;
  }
  return matching > (width * height) / 2;
}
