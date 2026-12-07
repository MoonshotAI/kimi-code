import { createHash } from 'node:crypto';

import { SPEC_REQUIRED_FILES } from './spec';

export function specRevisionBytes(files: Readonly<Record<string, string>>): Buffer {
  const parts: string[] = [];
  for (const name of SPEC_REQUIRED_FILES) {
    parts.push(`# ${name}\n\n${files[name] ?? ''}`);
  }
  return Buffer.from(parts.join('\n\n'), 'utf8');
}

export function specRevisionSha256(files: Readonly<Record<string, string>>): string {
  return createHash('sha256').update(specRevisionBytes(files)).digest('hex');
}