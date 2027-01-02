import { readFile, writeFile } from 'node:fs/promises';

import type { TestInfo } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';

const HIDDEN = '[redacted]';

export function redactWebLogin(text: string): string {
  return text.replaceAll(/([?#&]token=)[^&\s"'<>\\]+/gi, `$1${HIDDEN}`)
    .replaceAll(/^(\s*Token:\s*)\S+/gim, `$1${HIDDEN}`);
}

type Attachment = NonNullable<Parameters<TestInfo['attach']>[1]>;

export class Diagnostics {
  private readonly tokens = new Set<string>();

  remember(address: string): void {
    const fragment = new URL(address).hash.slice(1);
    const token = new URLSearchParams(fragment).get('token');
    if (token) {
      this.tokens.add(token);
      this.tokens.add(encodeURIComponent(token));
    }
  }

  text(value: string): string {
    let result = value;
    for (const token of this.tokens) result = result.replaceAll(token, HIDDEN);
    return redactWebLogin(result);
  }

  error(error: unknown): void {
    const seen = new Set<Error>();
    while (error instanceof Error && !seen.has(error)) {
      seen.add(error);
      error.message = this.text(error.message);
      if (error.stack) error.stack = this.text(error.stack);
      error = error.cause;
    }
  }

  async attach(info: TestInfo, name: string, attachment: Attachment): Promise<void> {
    if (attachment.path && attachment.contentType === 'application/zip' && this.tokens.size) {
      const entries = unzipSync(await readFile(attachment.path));
      for (const data of Object.values(entries)) {
        const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        for (const token of this.tokens) {
          const value = Buffer.from(token);
          for (let i = bytes.indexOf(value); i !== -1; i = bytes.indexOf(value, i + value.length)) {
            bytes.fill(42, i, i + value.length);
          }
        }
      }
      await writeFile(attachment.path, zipSync(entries, { level: 1 }));
    } else if (typeof attachment.body === 'string') {
      attachment = { ...attachment, body: this.text(attachment.body) };
    } else if (attachment.path && this.tokens.size && (!attachment.contentType || attachment.contentType.startsWith('text/'))) {
      const body = this.text(await readFile(attachment.path, 'utf8'));
      attachment = { body, contentType: attachment.contentType ?? 'text/plain' };
    }
    await info.attach(name, attachment);
  }
}
