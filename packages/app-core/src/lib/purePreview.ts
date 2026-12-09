
export function isPurePreviewFile(path: string, mime: string): boolean {
  if (mime.startsWith('image/') || mime === 'application/pdf') return true;
  return path.toLowerCase().endsWith('.pdf');
}

export type OfficeDocumentKind = 'word' | 'excel' | 'powerpoint';

const OFFICE_DOCUMENT_KINDS = new Map<string, OfficeDocumentKind>([
  ['doc', 'word'],
  ['docx', 'word'],
  ['xls', 'excel'],
  ['xlsx', 'excel'],
  ['ppt', 'powerpoint'],
  ['pptx', 'powerpoint'],
]);

export function officeDocumentKind(path: string): OfficeDocumentKind | null {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return extension === undefined ? null : (OFFICE_DOCUMENT_KINDS.get(extension) ?? null);
}

export function isOfficeDocumentPath(path: string): boolean {
  return officeDocumentKind(path) !== null;
}
