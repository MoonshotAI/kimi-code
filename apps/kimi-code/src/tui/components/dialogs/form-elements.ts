import { ScrollView, type ScrollStyle } from '@moonshot-ai/pi-tui/dom';

export function scrollingFrame(style: ScrollStyle): ScrollView {
  const frame = new ScrollView();
  Object.assign(frame.style, { scrollbarWidth: 'thin', ...style });
  return frame;
}
