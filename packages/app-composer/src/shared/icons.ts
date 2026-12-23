import RawFile from '~icons/kimi/file?raw';
import RawFolderOpen from '~icons/kimi/folder-open?raw';
import RawPlugin from '~icons/kimi/plugin?raw';
import RawSkill from '~icons/kimi/skill?raw';
import RawCopy from '~icons/kimi/copy?raw';
import RawCheck from '~icons/kimi/check?raw';
import RawExternalLinkLine from '~icons/ri/external-link-line?raw';
import RawTarget from '~icons/kimi/target?raw';
import RawEdit from '~icons/kimi/edit?raw';
import RawClose from '~icons/kimi/close?raw';
import RawPaperclip from '~icons/tabler/paperclip?raw';
import RawImage from '~icons/kimi/image?raw';
import RawVideoLine from '~icons/ri/video-line?raw';
import RawExpand from '~icons/kimi/expand?raw';
import RawChatQuoteLine from '~icons/ri/chat-quote-line?raw';
import RawBrowser from '~icons/kimi/browser?raw';
import RawFileText from '~icons/kimi/file-text?raw';
import RawComment from '~icons/kimi/comment?raw';
import RawSideChat from '~icons/kimi/side-chat?raw';
import RawGithub from '~icons/ri/github-fill?raw';
import RawGitlab from '~icons/ri/gitlab-fill?raw';
import RawJira from '~icons/tabler/brand-jira?raw';
import RawNotion from '~icons/ri/notion-fill?raw';
import RawFigma from '~icons/ri/figma-line?raw';
import RawStackoverflow from '~icons/ri/stack-overflow-line?raw';
import RawNpm from '~icons/ri/npmjs-line?raw';
import RawDocker from '~icons/tabler/brand-docker?raw';
import RawVercel from '~icons/ri/vercel-fill?raw';
import RawX from '~icons/ri/twitter-x-line?raw';
import RawYoutube from '~icons/ri/youtube-fill?raw';
import RawReddit from '~icons/ri/reddit-line?raw';
import RawMedium from '~icons/ri/medium-line?raw';
import RawZhihu from '~icons/ri/zhihu-line?raw';
import RawBilibili from '~icons/ri/bilibili-line?raw';
import RawWeibo from '~icons/ri/weibo-line?raw';
import RawGoogle from '~icons/ri/google-line?raw';
import RawSlack from '~icons/ri/slack-line?raw';
import RawDiscord from '~icons/ri/discord-line?raw';
import RawKimi from '~icons/kimi/kimi?raw';
import RawHuggingface from '@lobehub/icons-static-svg/icons/huggingface.svg?raw';
import RawLink from '~icons/ri/link?raw';

type IconName = 'file' | 'folder' | 'plugin' | 'skill' | 'session' | 'thread' | 'copy' | 'check' | 'external-link' | 'target' | 'file-edit' | 'close' | 'attachment' | 'image' | 'video' | 'fullscreen' | 'quote' | 'browser' | 'text' | 'kimi' | 'github' | 'gitlab' | 'jira' | 'notion' | 'figma' | 'stackoverflow' | 'huggingface' | 'npm' | 'docker' | 'vercel' | 'x' | 'youtube' | 'reddit' | 'medium' | 'zhihu' | 'bilibili' | 'weibo' | 'google' | 'slack' | 'discord' | 'link';
type IconSize = 'sm' | 'md' | 'lg';

const SIZE_PX: Record<IconSize, number> = { sm: 14, md: 16, lg: 20 };

const RAW: Record<IconName, string> = {
  file: RawFile,
  folder: RawFolderOpen,
  plugin: RawPlugin,
  skill: RawSkill,
  session: RawComment,
  thread: RawSideChat,
  copy: RawCopy,
  check: RawCheck,
  'external-link': RawExternalLinkLine,
  target: RawTarget,
  'file-edit': RawEdit,
  close: RawClose,
  attachment: RawPaperclip,
  image: RawImage,
  video: RawVideoLine,
  fullscreen: RawExpand,
  quote: RawChatQuoteLine,
  browser: RawBrowser,
  text: RawFileText,
  kimi: RawKimi,
  github: RawGithub,
  gitlab: RawGitlab,
  jira: RawJira,
  notion: RawNotion,
  figma: RawFigma,
  stackoverflow: RawStackoverflow,
  huggingface: RawHuggingface,
  npm: RawNpm,
  docker: RawDocker,
  vercel: RawVercel,
  x: RawX,
  youtube: RawYoutube,
  reddit: RawReddit,
  medium: RawMedium,
  zhihu: RawZhihu,
  bilibili: RawBilibili,
  weibo: RawWeibo,
  google: RawGoogle,
  slack: RawSlack,
  discord: RawDiscord,
  link: RawLink,
};

export function iconSvg(name: IconName, size: IconSize = 'md'): string {
  const px = SIZE_PX[size];
  return RAW[name]
    .replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\s(?:width|height)="[^"]*"/g, ''))
    .replace(/^<svg\b/, `<svg class="kw-icon" width="${px}" height="${px}" aria-hidden="true"`)
    .replace(/>\s+</g, '><')
    .trim();
}
