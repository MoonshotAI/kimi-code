import { describe, expect, it } from 'vitest';
import { createApp } from 'vue';
import { createI18n } from 'vue-i18n';
import { createKimiI18n, KimiI18nKey, useKimiI18n } from '../../../src/renderer/i18n';

describe('createKimiI18n', () => {
  it('returns the Chinese message for locale "zh"', () => {
    const i18n = createKimiI18n({ locale: 'zh' });
    expect(i18n.global.t('filePreview.copyCode')).toBe('复制代码');
  });

  it('returns the English message for locale "en"', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('filePreview.copyCode')).toBe('Copy code');
  });

  it('names the conversation being submitted and reports rating and attachment failures in Chinese', () => {
    const { t } = createKimiI18n({ locale: 'zh' }).global;
    expect(t('feedback.uploadConversation')).toBe('同时提交本次会话记录');
    expect(t('feedback.undoFailed')).toBe('取消评价失败');
    expect(t('feedback.uploadFailed', { names: '诊断日志' })).toBe('诊断日志提交失败');
    expect(t('feedback.retryUpload')).toBe('重试提交');
  });

  it('uses unified optional-first feedback contact placeholder in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('feedback.contactPlaceholder')).toBe('(Optional) Email address for follow-up');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('feedback.contactPlaceholder')).toBe('（选填）输入邮箱，便于我们跟进');
  });

  it('provides scoped skills and MCP empty copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('plugins.skills.emptyCustom')).toBe('No custom skills yet');
    expect(i18n.global.t('plugins.skills.emptyProject')).toBe('No custom skills in this project yet');
    expect(i18n.global.t('plugins.mcp.emptyCustom')).toBe('No custom servers yet. Click "Add MCP" at the top right to configure one');
    expect(i18n.global.t('plugins.mcp.emptyProject')).toBe('No custom servers in this project yet');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('plugins.skills.emptyCustom')).toBe('暂无自定义技能');
    expect(i18n.global.t('plugins.skills.emptyProject')).toBe('该项目暂无自定义技能');
    expect(i18n.global.t('plugins.mcp.emptyCustom')).toBe('暂无自定义服务器，可点击右上角「＋添加 MCP」配置');
    expect(i18n.global.t('plugins.mcp.emptyProject')).toBe('该项目暂无 MCP 服务器');
  });

  it('provides paste-image auto-mention settings copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('settings.composerSection')).toBe('Composer');
    expect(i18n.global.t('settings.pasteImageAutoMention')).toBe('Auto-mention pasted images');
    expect(i18n.global.t('settings.pasteImageAutoMentionHint')).toBe('Add an @ mention when you paste an image into the composer');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('settings.composerSection')).toBe('输入框');
    expect(i18n.global.t('settings.pasteImageAutoMention')).toBe('粘贴图片时自动提及');
    expect(i18n.global.t('settings.pasteImageAutoMentionHint')).toBe('在输入框中粘贴图片时自动添加 @ 提及');
  });

  it('provides inline slash trigger settings copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('settings.inlineSlashTrigger')).toBe('Use / for skills in drafts');
    expect(i18n.global.t('settings.inlineSlashTriggerHint')).toBe(
      'Type / in a draft to open the skills list and insert a skill tag',
    );
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('settings.inlineSlashTrigger')).toBe('正文中使用 / 唤起技能');
    expect(i18n.global.t('settings.inlineSlashTriggerHint')).toBe('在正文中输入 / 打开技能列表，选中后插入技能标签');
  });

  it('renders effort switch confirmation titles in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('model.switchEffortConfirmTitle', { from: 'high', to: 'max' })).toBe(
      'Confirm effort switch from high to max?',
    );
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('model.switchEffortConfirmTitle', { from: 'high', to: 'max' })).toBe(
      '确认把思考强度由 high 切换到 max？',
    );
  });

  it('renders the /goal description in full (pipe chars are escaped literals, not plural separators)', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('commands.goal.desc')).toBe(
      'Create/control a goal: /goal <objective>, /goal pause|resume|cancel',
    );
  });

  it('renders cron field labels in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('tools.cron.field.id')).toBe('ID');
    expect(i18n.global.t('tools.cron.field.cron')).toBe('Cron expression');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('tools.cron.field.id')).toBe('标识符');
    expect(i18n.global.t('tools.cron.field.cron')).toBe('Cron 表达式');
  });

  it('renders the worktree base row copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('worktreeSession.createdFrom', { ref: 'origin/main' })).toBe('Worktree from origin/main');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('worktreeSession.createdFrom', { ref: 'origin/main' })).toBe('工作树-基于 origin/main 创建');
  });

  it('renders manual compaction busy notices in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('commands.compactQueue.busy')).toBe('Session is busy — wait for the current turn to finish, then compact again.');
    expect(i18n.global.t('commands.compactQueue.compacting')).toBe('Compaction is already running — wait for it to finish');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('commands.compactQueue.busy')).toBe('会话正在生成中，请等待当前回合完成后再压缩。');
    expect(i18n.global.t('commands.compactQueue.compacting')).toBe('正在压缩上下文，请等待完成后再试');
  });

  it('renders workspace section heading and unnamed workspace fallback in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('account.workspaceSection')).toBe('Workspace');
    expect(i18n.global.t('account.unnamedWorkspace')).toBe('Not set');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('account.workspaceSection')).toBe('工作空间');
    expect(i18n.global.t('account.unnamedWorkspace')).toBe('未设置');
  });

  it('renders warning diagnostic session title and session ID labels in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('warnings.details.session')).toBe('Session');
    expect(i18n.global.t('warnings.details.sessionId')).toBe('Session ID');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('warnings.details.session')).toBe('会话');
    expect(i18n.global.t('warnings.details.sessionId')).toBe('Session ID');
  });
});

describe('every message', () => {
  const keysOf = (messages: object, prefix = ''): string[] =>
    Object.entries(messages).flatMap(([key, value]) =>
      typeof value === 'object' && value !== null ? keysOf(value, `${prefix}${key}.`) : [prefix + key]);

  it.each(['en', 'zh'] as const)('can be shown in %s', (locale) => {
    const { t, getLocaleMessage } = createKimiI18n({ locale }).global;
    const keys = keysOf(getLocaleMessage(locale));
    const broken = keys.filter((key) => {
      try {
        t(key);
        return false;
      } catch {
        return true;
      }
    });

    expect(keys).toContain('composer.localFolderOnRemote');
    expect(broken).toEqual([]);
  });

  it('tells the user to reference a path with @ when a local folder cannot be sent', () => {
    expect(createKimiI18n({ locale: 'en' }).global.t('composer.localFolderOnRemote')).toContain('use @ to reference');
    expect(createKimiI18n({ locale: 'zh' }).global.t('composer.localFolderOnRemote')).toContain('请改用 @ 引用');
  });
});

describe('useKimiI18n', () => {
  it('prefers the app-provided KimiI18nKey over the global vue-i18n', () => {
    const globalI18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en: { filePreview: { copyCode: 'GLOBAL' } } },
    });
    const app = createApp({});
    app.use(globalI18n);
    app.provide(KimiI18nKey, { t: (key: string) => `INJECTED:${key}` });

    let resolved = '';
    app.runWithContext(() => {
      resolved = useKimiI18n().t('filePreview.copyCode');
    });
    expect(resolved).toBe('INJECTED:filePreview.copyCode');
  });
});
