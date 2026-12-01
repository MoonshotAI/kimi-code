import RawFile from '~icons/kimi/file?raw';
import RawFolderOpen from '~icons/kimi/folder-open?raw';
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
import RawGithub from '~icons/ri/github-line?raw';
import RawLink from '~icons/ri/link?raw';

type IconName = 'file' | 'folder' | 'skill' | 'session' | 'copy' | 'check' | 'external-link' | 'target' | 'file-edit' | 'close' | 'attachment' | 'image' | 'video' | 'fullscreen' | 'quote' | 'browser' | 'text' | 'github' | 'link';
type IconSize = 'sm' | 'md' | 'lg';

const SIZE_PX: Record<IconSize, number> = { sm: 14, md: 16, lg: 20 };

const RAW: Record<IconName, string> = {
  file: RawFile,
  folder: RawFolderOpen,
  skill: RawSkill,
  session: RawComment,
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
  github: RawGithub,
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
