import { describe, expect, it } from 'vitest';

import { getDocumentPreviewKind, isOfficeDocumentPath, isPurePreviewFile } from './purePreview';

describe('getDocumentPreviewKind', () => {
  it.each([
    ['report.DOCX', undefined, 'docx'],
    ['C:\\share\\budget.XlSx', 'application/octet-stream', 'xlsx'],
    ['slide.pptx', '', 'pptx'],
    ['report.PDF', undefined, 'pdf'],
    ['rows.CsV', undefined, 'csv'],
    ['report', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
    ['report', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
    ['report', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
    ['report', 'APPLICATION/PDF', 'pdf'],
    ['report', 'text/csv; charset=utf-8', 'csv'],
    ['photo.JPG', 'application/octet-stream', 'image'],
    ['photo.webp', '', 'image'],
    ['drawing.svg', 'image/svg+xml', 'image'],
    ['photo', 'IMAGE/PNG; charset=utf-8', 'image'],
    ['recording.MP3', undefined, 'audio'],
    ['recording.wav', 'application/octet-stream', 'audio'],
    ['recording.m4a', 'audio/mp4', 'audio'],
    ['recording.aac', undefined, 'audio'],
    ['recording.flac', undefined, 'audio'],
    ['recording.opus', undefined, 'audio'],
    ['recording.ogg', 'audio/ogg', 'audio'],
    ['recording', 'audio/x-wav', 'audio'],
    ['movie.MP4', undefined, 'video'],
    ['movie.webm', 'application/octet-stream', 'video'],
    ['movie.ogv', 'video/ogg', 'video'],
    ['movie', 'video/mp4; codecs="avc1.42E01E"', 'video'],
    ['photo.png', 'audio/mpeg', 'image'],
    ['recording.mp3', 'video/mp4', 'audio'],
  ])('classifies %s with MIME %s as %s', (path, mime, kind) => {
    expect(getDocumentPreviewKind(path, mime)).toBe(kind);
  });

  it.each([
    ['legacy.doc', 'application/msword'],
    ['legacy.xls', 'application/vnd.ms-excel'],
    ['legacy.ppt', 'application/vnd.ms-powerpoint'],
    ['macro.docm', 'application/vnd.ms-word.document.macroenabled.12'],
    ['legacy', 'application/msword'],
    ['legacy', 'application/vnd.ms-excel'],
    ['legacy', 'application/vnd.ms-powerpoint'],
    ['macro', 'application/vnd.ms-word.document.macroenabled.12'],
    ['notes.docx.exe', 'application/octet-stream'],
    ['image.heic', 'image/heic'],
    ['recording.mid', 'audio/midi'],
    ['recording.amr', 'audio/amr'],
    ['movie.mov', 'video/quicktime'],
    ['movie.mkv', 'video/x-matroska'],
    ['stream.m3u8', 'application/vnd.apple.mpegurl'],
    ['backup.pdf/data.bin', undefined],
  ])('excludes %s with MIME %s', (path, mime) => {
    expect(getDocumentPreviewKind(path, mime)).toBeUndefined();
  });
});

describe('isOfficeDocumentPath', () => {
  it.each(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'DOCX'])('recognizes .%s files', (extension) => {
    expect(isOfficeDocumentPath(`/work/report.${extension}`)).toBe(true);
  });

  it.each(['txt', 'md', 'pdf', 'exe', 'docx.exe', 'docxx'])('rejects .%s files', (extension) => {
    expect(isOfficeDocumentPath(`/work/report.${extension}`)).toBe(false);
  });
});

describe('isPurePreviewFile', () => {
  it('matches image and pdf mime types regardless of extension', () => {
    expect(isPurePreviewFile('/work/noext', 'image/png')).toBe(true);
    expect(isPurePreviewFile('/work/photo.jfif', 'image/jpeg')).toBe(true);
    expect(isPurePreviewFile('/work/doc', 'application/pdf')).toBe(true);
  });

  it('falls back to the .pdf extension', () => {
    expect(isPurePreviewFile('/work/spec.pdf', 'application/octet-stream')).toBe(true);
    expect(isPurePreviewFile('/work/spec.PDF', '')).toBe(true);
  });

  it('keeps legacy media previews eligible for the text composer', () => {
    expect(isPurePreviewFile('/work/recording.mp3', 'application/octet-stream')).toBe(false);
    expect(isPurePreviewFile('/work/clip.mp4', 'video/mp4')).toBe(false);
    expect(isPurePreviewFile('/work/recording', 'audio/wav')).toBe(false);
  });

  it('rejects non-image mime for image-looking extensions and text files', () => {
    expect(isPurePreviewFile('/work/photo.png', 'text/plain')).toBe(false);
    expect(isPurePreviewFile('/work/photo.png', 'application/octet-stream')).toBe(false);
    expect(isPurePreviewFile('/work/main.ts', '')).toBe(false);
  });
});
