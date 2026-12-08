const DOCUMENT_PREVIEW_FORMATS = {
  docx: { extensions: ['docx'], mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'] },
  xlsx: { extensions: ['xlsx'], mimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'] },
  pptx: { extensions: ['pptx'], mimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'] },
  pdf: { extensions: ['pdf'], mimeTypes: ['application/pdf'] },
  csv: { extensions: ['csv'], mimeTypes: ['text/csv'] },
  image: {
    extensions: ['jpg', 'jpeg', 'jfif', 'png', 'apng', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'],
    mimeTypes: ['image/jpeg', 'image/png', 'image/apng', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon'],
  },
  audio: {
    extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus', 'weba'],
    mimeTypes: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/flac', 'audio/x-flac', 'audio/opus', 'audio/webm'],
  },
  video: {
    extensions: ['mp4', 'm4v', 'webm', 'ogv'],
    mimeTypes: ['video/mp4', 'video/x-m4v', 'video/webm', 'video/ogg'],
  },
} as const;

export type DocumentPreviewKind = keyof typeof DOCUMENT_PREVIEW_FORMATS;

export function getDocumentPreviewKind(path: string, mime?: string): DocumentPreviewKind | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  const formats = Object.entries(DOCUMENT_PREVIEW_FORMATS) as Array<[DocumentPreviewKind, { extensions: readonly string[]; mimeTypes: readonly string[] }]>;
  const byExtension = formats.find(([, format]) => extension !== undefined && format.extensions.includes(extension));
  if (byExtension !== undefined) return byExtension[0];
  const mimeType = mime?.split(';', 1)[0]?.trim().toLowerCase();
  return formats.find(([, format]) => mimeType !== undefined && format.mimeTypes.includes(mimeType))?.[0];
}

export function isPurePreviewFile(path: string, mime: string): boolean {
  if (mime.startsWith('image/') || mime === 'application/pdf') return true;
  return path.toLowerCase().endsWith('.pdf');
}

export function isOfficeDocumentPath(path: string): boolean {
  return /\.(?:docx?|xlsx?|pptx?)$/i.test(path);
}
