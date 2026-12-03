const READ_MEDIA_TOOL_RE = /^read[_-]?media(?:file)?$/i;

export function isReadMediaTool(toolName: string): boolean {
  return READ_MEDIA_TOOL_RE.test(toolName);
}
