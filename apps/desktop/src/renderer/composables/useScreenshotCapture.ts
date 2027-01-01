import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useActiveSession, useSessionViews } from '../client/composables';
import { warningsStore } from '../client/stores';
import type { Translator } from '../core/contracts';

type ScreenshotCaptureBridgeResult =
  | { status: 'ok'; pngBytes: Uint8Array; comment: string; captureId: string }
  | { status: 'completed' }
  | { status: 'cancelled' }
  | { status: 'denied' }
  | { status: 'error'; reason: string; captureId?: string };

interface ScreenshotBridge {
  captureScreenshot?: () => Promise<ScreenshotCaptureBridgeResult>;
  onScreenshotHotkey?: (cb: () => void) => () => void;
  onScreenshotHotkeyResult?: (cb: (result: ScreenshotCaptureBridgeResult) => void) => () => void;
}

export interface ScreenshotComposer {
  hasInsertableComposer: () => boolean;
  insertScreenshotAnnotation: (file: File, comment: string) => boolean;
  focusComposer: () => void;
}

function captureBridge(): ScreenshotBridge | undefined {
  return (window as { kimiDesktop?: ScreenshotBridge }).kimiDesktop;
}

export function canCaptureScreenshot(): boolean {
  return typeof captureBridge()?.captureScreenshot === 'function';
}

export function useScreenshotCapture({ composer, t }: { composer: () => ScreenshotComposer | null; t: Translator }) {
  const { activeSessionId } = useActiveSession();
  const { sessions } = useSessionViews();

  let screenshotInFlight = false;
  let awaitingHotkeyScreenshotResult = false;
  let hotkeyScreenshotTargetSessionId: string | undefined;
  let lastConsumedScreenshotCaptureId: string | undefined;
  const pendingScreenshotInserts = ref<Array<{ file: File; comment: string; sessionId: string | undefined }>>([]);

  function isSessionMissing(sessionId: string | undefined, knownIds?: ReadonlySet<string>): boolean {
    if (sessionId === undefined || sessionId === '') return false;
    if (knownIds !== undefined) return !knownIds.has(sessionId);
    return !sessions.value.some((session) => session.id === sessionId);
  }

  watch(
    () => [activeSessionId.value, composer()?.hasInsertableComposer() ?? false, sessions.value.map((session) => session.id).join('\n')] as const,
    ([sid, ready, sessionIds]) => {
      if (pendingScreenshotInserts.value.length === 0) return;
      const known = new Set(sessionIds.split('\n').filter(Boolean));
      const remaining: typeof pendingScreenshotInserts.value = [];
      for (const item of pendingScreenshotInserts.value) {
        if (isSessionMissing(item.sessionId, known)) {
          warningsStore().pushWarning({ severity: 'warning', title: t('composer.screenshotSessionGone') });
          continue;
        }
        if (!ready || item.sessionId !== sid) {
          remaining.push(item);
          continue;
        }
        if (composer()?.insertScreenshotAnnotation(item.file, item.comment) !== true) remaining.push(item);
      }
      pendingScreenshotInserts.value = remaining;
    },
  );

  function consumeScreenshotResult(result: ScreenshotCaptureBridgeResult, targetSessionId: string | undefined): void {
    const captureId = result.status === 'ok' ? result.captureId : result.status === 'error' ? result.captureId : undefined;
    if (captureId !== undefined && captureId !== '' && captureId === lastConsumedScreenshotCaptureId) return;
    if (captureId !== undefined && captureId !== '') lastConsumedScreenshotCaptureId = captureId;
    if (result.status === 'ok') {
      if (isSessionMissing(targetSessionId)) {
        warningsStore().pushWarning({ severity: 'warning', title: t('composer.screenshotSessionGone') });
        return;
      }
      const bytes = new Uint8Array(result.pngBytes.byteLength);
      bytes.set(result.pngBytes);
      const file = new File([bytes.buffer], `screenshot-${Date.now()}.png`, { type: 'image/png' });
      const comment = result.comment.trim();
      const canInsertNow = targetSessionId === activeSessionId.value
        && composer()?.hasInsertableComposer() === true;
      if (!canInsertNow || composer()?.insertScreenshotAnnotation(file, comment) !== true) {
        pendingScreenshotInserts.value = [
          ...pendingScreenshotInserts.value,
          { file, comment, sessionId: targetSessionId },
        ];
      } else {
        composer()?.focusComposer();
      }
    } else if (result.status === 'error') {
      warningsStore().pushWarning({ severity: 'warning', title: t('composer.screenshotFailed') });
    }
  }

  async function captureScreenshot(): Promise<void> {
    const bridge = captureBridge();
    if (typeof bridge?.captureScreenshot !== 'function' || screenshotInFlight) return;
    const targetSessionId = activeSessionId.value;
    screenshotInFlight = true;
    try {
      consumeScreenshotResult(await bridge.captureScreenshot(), targetSessionId);
    } finally {
      screenshotInFlight = false;
    }
  }

  function armHotkeyScreenshot(): void {
    if (screenshotInFlight) return;
    hotkeyScreenshotTargetSessionId = activeSessionId.value;
    awaitingHotkeyScreenshotResult = true;
  }

  function consumeHotkeyScreenshotResult(result: ScreenshotCaptureBridgeResult): void {
    if (!awaitingHotkeyScreenshotResult) return;
    awaitingHotkeyScreenshotResult = false;
    if (screenshotInFlight) return;
    consumeScreenshotResult(result, hotkeyScreenshotTargetSessionId);
  }

  let offHotkey: (() => void) | undefined;
  let offHotkeyResult: (() => void) | undefined;
  onMounted(() => {
    offHotkey = captureBridge()?.onScreenshotHotkey?.(armHotkeyScreenshot);
    offHotkeyResult = captureBridge()?.onScreenshotHotkeyResult?.(consumeHotkeyScreenshotResult);
  });
  onUnmounted(() => {
    offHotkey?.();
    offHotkeyResult?.();
  });

  return { captureScreenshot };
}
