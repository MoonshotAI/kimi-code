import { FEEDBACK_VERSION_PREFIX } from '#/constant/app';
import { t, type LocalizedText } from '#/tui/i18n';

export {
  FEEDBACK_ISSUE_URL,
  FEEDBACK_TELEMETRY_EVENT,
  FEEDBACK_VERSION_PREFIX,
  kimiCodeSignupUrl,
} from '#/constant/app';

export const FEEDBACK_STATUS_SUBMITTING: LocalizedText = {
  en: 'Submitting feedback…',
  zh: '正在提交反馈…',
};
export const FEEDBACK_STATUS_UPLOADING: LocalizedText = {
  en: 'Uploading attachments, this could take a few minutes…',
  zh: '正在上传附件，可能需要几分钟…',
};
export const FEEDBACK_STATUS_SUCCESS: LocalizedText = {
  en: "Thanks for taking the time to write this. It'll help us make Kimi better",
  zh: '感谢你的反馈，它会帮助我们把 Kimi 做得更好',
};
export const FEEDBACK_STATUS_CANCELLED: LocalizedText = {
  en: 'Feedback cancelled.',
  zh: '已取消反馈。',
};
export const FEEDBACK_STATUS_NETWORK_ERROR: LocalizedText = {
  en: 'Network error, failed to submit feedback.',
  zh: '网络错误，反馈提交失败。',
};
export const FEEDBACK_STATUS_FALLBACK: LocalizedText = {
  en: 'Opening GitHub Issues as fallback…',
  zh: '正在改为打开 GitHub Issues…',
};
export const FEEDBACK_STATUS_NOT_SIGNED_IN: LocalizedText = {
  en: "You're not signed in. Sign up or leave feedback on GitHub:",
  zh: '你还没有登录。注册账号，或在 GitHub 上反馈：',
};
export const FEEDBACK_STATUS_UPLOAD_FAILED: LocalizedText = {
  en: 'Feedback sent; attachment upload failed — see feedback-upload.log.',
  zh: '反馈已发送，但附件上传失败，详见 feedback-upload.log。',
};

export function feedbackHttpErrorMessage(status: number): string {
  return t({
    en: `Failed to submit feedback (HTTP ${String(status)}).`,
    zh: `提交反馈失败（HTTP ${String(status)}）。`,
  });
}

export function feedbackSessionLine(sessionId: string): string {
  return t({ en: `Session: ${sessionId}`, zh: `会话：${sessionId}` });
}

export function feedbackIdLine(feedbackId: number): string {
  return t({ en: `Feedback ID: ${String(feedbackId)}`, zh: `反馈 ID：${String(feedbackId)}` });
}

export function errorReportHintLine(): string {
  return t({
    en: "If this persists, run `/export-debug-zip` and share the file with us for diagnosis. Please don't share it publicly.",
    zh: '如果问题持续出现，运行 `/export-debug-zip` 并把导出的文件发给我们排查。不要公开分享这个文件。',
  });
}

export function withFeedbackVersionPrefix(version: string): string {
  return `${FEEDBACK_VERSION_PREFIX}${version}`;
}
