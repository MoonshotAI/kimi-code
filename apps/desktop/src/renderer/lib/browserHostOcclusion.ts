export interface BrowserHostOcclusionInput {
  interruptiveOverlayOpen: boolean;
  globalFeedbackOpen: boolean;
  inAppMenuOpen: boolean;
}

export function isBrowserHostOccluded(input: BrowserHostOcclusionInput): boolean {
  return input.interruptiveOverlayOpen || input.globalFeedbackOpen || input.inAppMenuOpen;
}
