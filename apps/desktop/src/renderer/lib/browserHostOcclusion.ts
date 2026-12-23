export interface BrowserHostOcclusionInput {
  initialized?: boolean;
  interruptiveOverlayOpen: boolean;
  globalFeedbackOpen: boolean;
  inAppMenuOpen: boolean;
  inAppTooltipOpen?: boolean;
  chatCardOverPage?: boolean;
}

export function isBrowserHostModalOccluded(
  input: Pick<BrowserHostOcclusionInput, 'initialized' | 'interruptiveOverlayOpen' | 'globalFeedbackOpen'>,
): boolean {
  return !(input.initialized ?? true) || input.interruptiveOverlayOpen || input.globalFeedbackOpen;
}

export function isBrowserHostFloatingOccluded(
  input: Pick<BrowserHostOcclusionInput, 'inAppMenuOpen' | 'inAppTooltipOpen' | 'chatCardOverPage'>,
): boolean {
  return input.inAppMenuOpen || Boolean(input.inAppTooltipOpen) || Boolean(input.chatCardOverPage);
}

export function isBrowserHostOccluded(input: BrowserHostOcclusionInput): boolean {
  return isBrowserHostModalOccluded(input) || isBrowserHostFloatingOccluded(input);
}
