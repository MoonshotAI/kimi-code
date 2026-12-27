import { withoutReminders, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import { PNG } from 'pngjs';

import type { PictureColor } from './verbs';

export interface PastedImage {
  readonly source: Uint8Array;
  readonly index: number;
  readonly steer: boolean;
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

function extendsUnansweredInput(previous: Attempt | undefined, current: Attempt | undefined): boolean {
  if (previous?.state !== 'aborted' || !current) return false;
  if (lastReply(previous.view.messages) !== lastReply(current.view.messages)) return false;
  const before = inputText(previous);
  const after = inputText(current);
  return before.length > 0 && after.length > before.length && before.every((text, i) => after[i] === text);
}

export function pastesByRequest(pastes: readonly PastedImage[], requests: readonly Attempt[]): Map<number, Uint8Array[]> {
  const batches = new Map<number, Uint8Array[]>();
  for (const { index, source, steer } of pastes) {
    const batch = batches.get(index);
    if (batch) {
      batch.push(source);
      continue;
    }
    let start = index;
    while (steer && extendsUnansweredInput(requests[start - 1], requests[start])) {
      start--;
      if (batches.has(start)) break;
    }
    batches.set(index, [...(batches.get(start) ?? []), source]);
  }
  return batches;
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
