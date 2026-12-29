import { performance } from 'node:perf_hooks';

import { Text, TuiAltScreen, TuiDomScreen, VStack, type Terminal } from '@moonshot-ai/pi-tui';

import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { TranscriptView } from '#/tui/components/messages/transcript-view';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';

const COLUMNS = 80;
const ROWS = 50;
const MESSAGE_COUNT = 2_500;
const WARMUP_FRAMES = 20;
const FRAMES = 200;

class NullTerminal implements Terminal {
  columns = COLUMNS;
  rows = ROWS;
  start(): void {}
  stop(): void {}
  async drainInput(): Promise<void> {}
  write(): void {}
  get kittyProtocolActive(): boolean {
    return false;
  }
  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  setProgramStatus(): void {}
}

const userText = [
  'Please inspect this implementation carefully and report the relevant behavior.',
  '- preserve correctness',
  '- include concrete evidence',
].join('\n');

const assistantMarkdown = [
  '## Analysis',
  '',
  'This response contains representative prose with **inline styles**, a [link](https://example.com), and enough words to wrap across terminal rows at realistic widths.',
  '',
  '1. First item with explanatory text and a concrete example.',
  '2. Second item with more explanatory text and another example.',
  '',
  '```ts',
  'function render(width: number): string[] {',
  '  return children.flatMap((child) => child.render(width));',
  '}',
  '```',
  '',
  '> A quoted conclusion with enough text to exercise wrapping and inline rendering.',
].join('\n');

const host = process.argv[2] ?? 'dom';
if (host !== 'alt' && host !== 'dom') throw new Error(`Unknown host ${host}: pass alt or dom`);
const PRESENTATION = {
  turns: { toolCallDensity: 'compact', thinking: 'grouped' },
  tools: { toolCallDensity: 'compact', thinking: 'grouped' },
  cards: { toolCallDensity: 'ungrouped', thinking: 'ungrouped' },
} as const;
const items = process.argv[3] ?? 'turns';
if (!Object.hasOwn(PRESENTATION, items)) {
  throw new Error(
    `Unknown transcript ${items}: pass turns for user and assistant messages, which are element trees, ` +
      'tools to put a thinking block and a tool call, which render as lines, in every turn and fold them into groups, ' +
      'or cards to show the same thinking blocks and tool cards ungrouped',
  );
}
const presentation = PRESENTATION[items as keyof typeof PRESENTATION];
const terminal = new NullTerminal();
const tui = host === 'dom' ? new TuiDomScreen(terminal) : new TuiAltScreen(terminal, false);
if (tui instanceof TuiDomScreen) tui.document.theme = documentTheme(currentTheme.palette);
const transcript = new TranscriptContainer(CHROME_GUTTER, CHROME_GUTTER, tui);
transcript.setPresentationOptions({ fullscreen: true, ...presentation });
const collectGarbage = (globalThis as { gc?: () => void }).gc;
const heapInUse = (): number => {
  collectGarbage?.();
  return process.memoryUsage().heapUsed;
};
const heapBefore = heapInUse();
const buildStart = performance.now();
let streaming: AssistantMessageComponent | undefined;
for (let index = 0; index < MESSAGE_COUNT; index++) {
  if (index % 2 === 0) {
    const message = new UserMessageComponent(userText);
    markTranscriptComponent(message, {
      id: `user-${index}`,
      kind: 'user',
      content: userText,
      renderMode: 'plain',
    });
    transcript.addChild(message);
  } else {
    if (items !== 'turns') {
      const thinking = new ThinkingComponent('Checking the files this change touches.', true, 'finalized');
      thinking.finalize({ known: true, ms: 3_000 });
      transcript.addChild(thinking);
      transcript.addChild(
        new ToolCallComponent(
          { id: `read-${index}`, name: 'Read', args: { path: `/work/file-${index}.ts` } },
          { tool_call_id: `read-${index}`, output: 'content', is_error: false },
          undefined,
          '/work',
        ),
      );
    }
    streaming = new AssistantMessageComponent();
    streaming.updateContent(assistantMarkdown);
    transcript.addChild(streaming);
  }
}
if (streaming === undefined) throw new Error('The benchmark needs an assistant message');
const assistant = streaming;
const buildMs = performance.now() - buildStart;
const heapAfter = heapInUse();
const megabytes = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);
console.log(
  `build: ${buildMs.toFixed(1)} ms for ${MESSAGE_COUNT} messages; heap ${megabytes(heapAfter)} MB in use, ` +
    `${megabytes(heapAfter - heapBefore)} MB of it added by the build ` +
    (collectGarbage === undefined ? '(no gc: run node with --expose-gc to collect garbage first)' : '(after gc)'),
);

const view = new TranscriptView(transcript);
const editor = new Text('> ', 0, 0);
const root = new VStack([
  { component: view, basis: 0, grow: 1, shrink: 1, minSize: 1 },
  { component: new VStack([editor]), basis: 'auto', minSize: 1 },
]);
tui.setLayoutRoot(root);
if (tui instanceof TuiDomScreen) {
  view.followScroll(tui);
} else {
  tui.addLayoutEffect(() => {
    if (view.updateStickyMessage()) tui.requestRender();
  });
}
tui.start();
const frame = (): void => (tui as unknown as { doRender(): void }).doRender();
tui.requestRender();
frame();
tui.scrollToTop();
tui.scrollBy(Math.floor(transcript.render(COLUMNS).length / 2));
for (let index = 0; index < WARMUP_FRAMES; index++) {
  tui.requestRender();
  frame();
}

function measure(name: string, beforeFrame: (index: number) => void): void {
  const start = performance.now();
  for (let index = 0; index < FRAMES; index++) {
    beforeFrame(index);
    frame();
  }
  console.log(`${name}: ${((performance.now() - start) / FRAMES).toFixed(3)} ms/frame`);
}

measure('stream', (index) => {
  assistant.updateContent(`${assistantMarkdown}\n\nstream ${'word '.repeat(index + 1)}`);
  tui.requestRender();
});
measure('scroll', (index) => {
  tui.scrollBy(index % 40 < 20 ? 1 : -1);
});
measure('type', (index) => {
  editor.setText(`> ${'x'.repeat(index % 60)}`);
  tui.requestRender();
});
tui.stop();
