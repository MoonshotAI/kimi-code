import { Busboy } from '@fastify/busboy';

import { mp4Seconds } from '#/model/acceptance/media';
import type { IncomingRequest } from '#/model/transport';

export type FileReply =
  | { readonly status: number; readonly body: unknown }
  | { readonly disconnect: true };

export interface FileHandlers {
  /** Without a reply, the file is taken or refused as the real service would. */
  upload?(upload: UploadFacts): FileReply | undefined;
  read?(id: string): FileReply;
}

export type UploadState = 'stored' | 'held' | 'aborted' | 'rejected';

export interface FileUpload extends UploadFacts {
  readonly index: number;
  readonly id: string;
  readonly contentType: string;
  readonly rawBody: string;
  readonly state: UploadState;
}

export interface UploadFacts {
  readonly filename: string;
  readonly purpose: string;
  readonly fileContentType?: string;
  readonly videoSeconds?: number;
  fileBytes(): Promise<Uint8Array>;
}

export function uploadFactsOf(incoming: IncomingRequest): UploadFacts {
  const body = incoming.body;
  const purpose = /name="purpose"\r?\n(?:[^\r\n]+\r?\n)*\r?\n([^\r\n]*)/.exec(body)?.[1] ?? '';
  const filename = /name="file";\s*filename="([^"]*)"/.exec(body)?.[1] ?? '';
  const fileContentType = /name="file";[^\r\n]*\r?\nContent-Type:\s*([^\r\n]+)/i.exec(body)?.[1];
  const bytes = incoming.bytes;
  const videoSeconds = mp4Seconds(bytes);
  const contentType = incoming.headers['content-type'] ?? '';
  return {
    filename, purpose,
    ...(fileContentType === undefined ? {} : { fileContentType }),
    ...(videoSeconds === undefined ? {} : { videoSeconds }),
    fileBytes: () => readFilePart(bytes, contentType),
  };
}

/** The real files endpoint reads a QuickTime or 3GP video only when its name ends in `.mp4`. Measured on 2026-12-30. */
export function isUnreadableVideo(filename: string, body: string): boolean {
  return /\r\n\r\n[\s\S]{4}ftyp(?:qt {2}|3g)/.test(body) && !/\.mp4$/i.test(filename);
}

function readFilePart(bytes: Uint8Array, contentType: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const parser = new Busboy({ headers: { 'content-type': contentType } });
    const chunks: Buffer[] = [];
    let files = 0;
    parser.on('error', reject);
    parser.on('file', (field, stream) => {
      stream.on('error', reject);
      if (field !== 'file') {
        stream.resume();
        return;
      }
      files++;
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    });
    parser.on('finish', () => {
      if (files !== 1) reject(new Error('Expected exactly one file part in the upload.'));
      else resolve(new Uint8Array(Buffer.concat(chunks)));
    });
    parser.end(bytes);
  });
}

export function fileObjectOf(upload: FileUpload): Record<string, unknown> {
  return {
    id: upload.id,
    object: 'file',
    bytes: upload.rawBody.length,
    created_at: 0,
    filename: upload.filename,
    purpose: upload.purpose,
    status: upload.state === 'rejected' ? 'error' : 'ready',
    status_details: upload.state === 'rejected' ? 'parsing failed' : '',
    file_type: upload.fileContentType ?? '',
  };
}
