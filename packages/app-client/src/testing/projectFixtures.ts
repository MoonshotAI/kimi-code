import type {
  AppPendingProjectMessage,
  AppProjectDetail,
  AppProjectFile,
  AppProjectFileKind,
  AppProjectOutput,
  AppProjectPin,
  AppProjectRole,
  AppProjectRoleModel,
  AppProjectScriptState,
  AppProjectSummary,
  AppProjectThread,
  AppProjectToolServer,
  AppProjectUsage,
  AppProjectWorktree,
  AppProjectWorktreeInventory,
  AppThreadUsage,
  AppMainFolderUser,
} from '@moonshot-ai/app-core/api';
import { projectThreadCountsOf } from '../lib/projectThreads';

export const PROJECT_FIXTURE_NOW = '2026-12-24T11:00:00.000Z';
export const PROJECT_FIXTURE_ID = 'atlas';
export const PROJECT_FIXTURE_SESSION_ID = 'session_atlas';

const NOW = Date.parse(PROJECT_FIXTURE_NOW);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;
const HOME = '/home/user';

function ago(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

export interface FixtureFolderNode {
  name: string;
  size?: number;
  updatedAt: string;
  children?: FixtureFolderNode[];
}

export interface ProjectFixture {
  detail: AppProjectDetail;
  sessionId: string;
  threads: AppProjectThread[];
  mainFolderUsers: AppMainFolderUser[];
  pendingMessages: AppPendingProjectMessage[];
  memoryContent: Record<string, string>;
  folders: Record<string, FixtureFolderNode[]>;
  fileContent: Record<string, string>;
  usage: AppProjectUsage;
  worktrees: AppProjectWorktreeInventory;
  conflicts: Record<string, string[]>;
  mergeLogs: Record<string, { sha: string; subject: string }[]>;
  scripts: AppProjectScriptState[];
  tools: AppProjectToolServer[];
}

export function fakeSha256(content: string): string {
  let out = '';
  for (let seed = 0; seed < 8; seed += 1) {
    let hash = 0x811c9dc5 ^ (seed * 0x9e3779b1);
    for (let index = 0; index < content.length; index += 1) {
      hash = Math.imul(hash ^ content.charCodeAt(index), 0x01000193);
    }
    out += (hash >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

export function threadUsageFixture(overrides: Partial<AppThreadUsage> = {}): AppThreadUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreation: 0,
    turns: 0,
    updatedAt: PROJECT_FIXTURE_NOW,
    ...overrides,
  };
}

export function projectThreadFixture(overrides: Partial<AppProjectThread> = {}): AppProjectThread {
  const title = overrides.title ?? 'Fix checkout tests';
  return {
    id: 'thread-1',
    title,
    brief: `${title}. Keep the change small, and say how you checked it.`,
    status: 'idle',
    model: 'kimi-k2.5',
    thinking: 'medium',
    effectivePermissionMode: 'yolo',
    createdAt: ago(DAY),
    updatedAt: ago(5 * MINUTE),
    ...overrides,
  };
}

export function projectRoleFixture(overrides: Partial<AppProjectRole> = {}): AppProjectRole {
  const id = overrides.id ?? 'implementer';
  const { model = 'kimi-k2.5', thinking = 'high' } = overrides;
  return {
    id,
    name: 'Implementer',
    file: `${id}.md`,
    description: '',
    whenToUse: 'For work that changes code.',
    icon: 'x-code',
    color: 'blue',
    models: [{ model, from: thinking, to: thinking }],
    model,
    thinking,
    prompt: 'Make the smallest change that solves the problem. Run the tests before you finish.',
    raw: '',
    updatedAt: ago(DAY),
    ...overrides,
  };
}

export function projectFileFixture(overrides: Partial<AppProjectFile> = {}): AppProjectFile {
  const name = overrides.name ?? 'architecture.md';
  return {
    id: 'file-1',
    kind: 'file',
    name,
    path: `${HOME}/Documents/atlas/${name}`,
    size: 12 * KB,
    mimeType: mimeTypeOf(name),
    createdAt: ago(DAY),
    updatedAt: ago(HOUR),
    ...overrides,
  };
}

export function projectWorktreeFixture(overrides: Partial<AppProjectWorktree> = {}): AppProjectWorktree {
  const name = overrides.name ?? '1224-a7f3';
  return {
    id: `wt-${name.replace('-', '')}`,
    projectId: PROJECT_FIXTURE_ID,
    path: `${HOME}/.kimi-code/worktrees/atlas-reader/${name}`,
    repoRoot: `${HOME}/Developer/atlas-reader`,
    name,
    branch: `agent/${name}`,
    branchCreatedByApp: true,
    baseRef: 'main',
    baseCommit: '4e1f9b27c6a08d35f1b2c7d94e60a8b3125fd7c0',
    targetBranch: 'main',
    state: 'in_use',
    sizeBytes: Math.round(1.4 * GB),
    createdAt: ago(5 * HOUR),
    updatedAt: ago(HOUR),
    ...overrides,
  };
}

function modelsOfShortForm(model: string | undefined, thinking: string | undefined): AppProjectRoleModel[] {
  return model === undefined ? [] : [{ model, ...(thinking === undefined ? {} : { from: thinking, to: thinking }) }];
}

export function projectDetailFixture(overrides: Partial<AppProjectDetail> = {}): AppProjectDetail {
  const id = overrides.id ?? 'project-1';
  const rootDir = `${HOME}/.kimi-code/projects/${id}`;
  return {
    id,
    name: 'Billing API v2',
    description: '',
    workspaceId: `ws-${id}`,
    workspacePath: `${HOME}/Developer/billing-api`,
    coordinatorSessionId: `session_${id}`,
    coordinatorModels: modelsOfShortForm(overrides.coordinatorModel, overrides.coordinatorThinking),
    defaultThreadModels: modelsOfShortForm(overrides.defaultThreadModel, overrides.defaultThreadThinking),
    files: [],
    threadCounts: { waitingOnYou: 0, working: 0, queued: 0, idle: 0, done: 0, failed: 0, stopped: 0, interrupted: 0 },
    lastActivityAt: overrides.updatedAt ?? ago(DAY),
    recentFinishes: [],
    createdAt: ago(9 * DAY),
    updatedAt: ago(DAY),
    instructions: '',
    memory: [],
    outputs: [],
    pins: [],
    roles: [],
    paths: {
      rootDir,
      filesDir: `${rootDir}/files`,
      memoryDir: `${rootDir}/memory`,
      outputsDir: `${rootDir}/outputs`,
      rolesDir: `${rootDir}/roles`,
    },
    ...overrides,
  };
}

export function projectSummaryOf(detail: AppProjectDetail): AppProjectSummary {
  const { instructions: _i, memory: _m, outputs: _o, pins: _pins, roles: _r, paths: _p, ...summary } = detail;
  return summary;
}

export function recentFinishesOf(threads: readonly AppProjectThread[]): AppProjectSummary['recentFinishes'] {
  return threads
    .flatMap(({ id, lastTurn }) =>
      lastTurn === undefined || lastTurn.outcome === 'stopped' || lastTurn.outcome === 'blocked'
        ? []
        : [{ threadId: id, at: lastTurn.at }],
    )
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, 20);
}

export function projectToolsFixture(): AppProjectToolServer[] {
  return [
    {
      name: 'figma',
      status: 'needs_auth',
      tools: [],
    },
    {
      name: 'linear',
      status: 'connected',
      tools: [
        { name: 'create_issue', description: 'Create an issue' },
        { name: 'list_issues', description: 'List issues in a team' },
        { name: 'update_issue', description: 'Change an issue' },
      ],
    },
    { name: 'sentry_logs', status: 'disconnected', tools: [] },
  ];
}

export function mimeTypeOf(name: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const types: Record<string, string> = {
    md: 'text/markdown',
    txt: 'text/plain',
    csv: 'text/csv',
    json: 'application/json',
    yaml: 'application/yaml',
    ts: 'text/typescript',
    bib: 'text/plain',
    pdf: 'application/pdf',
    png: 'image/png',
    zip: 'application/zip',
  };
  return extension === undefined ? undefined : types[extension];
}

const REVIEW_PROMPT = `Read the whole diff before commenting. Look for wrong behaviour first, then missing tests. Give the file, the line and how to trigger each problem.

Check these every time:
- Time zones and end dates
- Empty, very long and right-to-left text
- What happens when the network drops halfway

Leave style alone unless it hides a mistake. If nothing is wrong, say so in one line.`;

export function defaultProjectRolesFixture(): AppProjectRole[] {
  return [
    projectRoleFixture(),
    projectRoleFixture({
      id: 'reviewer',
      name: 'Reviewer',
      icon: 'x-eye',
      color: 'violet',
      whenToUse: 'When a change is finished, or a branch needs a second look.',
      prompt: REVIEW_PROMPT,
    }),
    projectRoleFixture({
      id: 'researcher',
      name: 'Researcher',
      icon: 'microscope',
      color: 'teal',
      whenToUse: 'For questions to answer before anyone writes code.',
      thinking: 'low',
      prompt: 'Answer from the code and the docs. Give a source for each claim.',
    }),
    projectRoleFixture({
      id: 'writer',
      name: 'Writer',
      icon: 'pencil',
      color: 'pink',
      whenToUse: 'For docs, release notes and text in the app.',
      thinking: 'low',
      prompt: 'Write for someone who has never used the app. One idea in each sentence.',
    }),
  ];
}

type RoleKey = 'I' | 'R' | 'Q' | 'W';
const ROLE_OF: Record<RoleKey, { id: string; name: string }> = {
  I: { id: 'implementer', name: 'Implementer' },
  R: { id: 'reviewer', name: 'Reviewer' },
  Q: { id: 'researcher', name: 'Researcher' },
  W: { id: 'writer', name: 'Writer' },
};

const WORKING_LINES = `Remember the last page in every paper|I|3
Speed up the first load on slow phones|I|3
Find why sync stops after a wake|Q|5
Let people reorder their libraries|I|6
Review the import queue branch|R|8
Add keyboard shortcuts to the reader|I|9
Move avatars out of the database|I|11
Compare three PDF text extractors|Q|14
Show a message when storage is full|I|15
Test exports with right-to-left text|R|18
Cut the size of the settings page|I|21
Check colour contrast in both themes|R|24`;

const IDLE_LINES = `Fix the title of shared links|I|6|Shared links now show the paper’s title and first author. Older links pick it up the next time someone opens them.
Stop duplicate reading reminders|I|7|Reminders were sent once per device. They now go out once per person, on the device used last.
Shorten the sign-in email|W|7|The email is down to three lines, and the link comes first.
Keep highlights after a re-upload|I|9|Highlights are matched by their text, so 97 of 100 in the test set stay in place. The other three are listed at the end of the paper.
Name the unused database indexes|Q|12|Four indexes were not used in the last 30 days. Together they take 2.1 GB, and I haven’t removed any.
Sort search results by last opened|I|13|Results you opened recently come first. The old order is still there under Sort by title.
Explain sharing on the help page|W|40
Find the slowest ten API calls|Q|52
Review the new export format|R|60
Open links from papers in a new tab|I|60
Test the reader with VoiceOver|R|60
Group reading statistics by week|I|120
Trim the crash report before sending|I|120
Check the licence of each font|Q|120
Let editors remove their own comments|I|180
Review the storage cleanup job|R|180
Make the table of contents resizable|I|180
Compare hosting prices for Europe|Q|240
Undo for deleted highlights|I|240
Rename folders without a reload|I|300
List what the mobile app caches|Q|300
Review the password rules|R|360
Write release notes for 3.2|W|360`;

const DONE_LINES = `Rate-limit the search API|I|Search now allows 60 requests a minute per user. Past that, the API answers 429 with a retry time.
Dark theme for the reader|I|The reader follows the system theme. Figures keep a white background so charts stay readable.
Remove old sign-in flags|I|I removed three flags and the code behind them. All tests pass.
Fix the blank page after sign-out|I
Import references from BibTeX|I
Review the BibTeX importer|R
Export notes as Markdown|I
Resize figures in the reader|I
Keep the sidebar width|I
Fix page numbers in scanned papers|I
Cache author pictures|I
Find out why Safari drops the font|Q
Add a loading state to libraries|I
Review the payment changes|R
Show who shared a library|I
Fix the time zone in receipts|I
Move email templates into the repo|I
Shorten error messages in imports|W
Check what other readers do with footnotes|Q
Fold long author lists|I
Test uploads over 100 MB|R
Limit file names to 120 characters|I
Copy a citation with one click|I
Fix the scroll jump in long papers|I
Add tags to papers|I
Filter a library by tag|I
Review the tags database change|R
Load comments only when opened|I
Send fewer events to analytics|I
Drop support for the old export|I
Find unused translations|Q
Rewrite the empty library text|W
Fix a crash on papers without a title|I
Add an index on last opened|I
Warn before leaving an unsaved note|I
Open the reader at the last page|I
Fix the print layout|I
Review keyboard focus in dialogs|R
Make buttons easier to hit on touch|I
Update the privacy page|W
Rotate the signing keys|I
Compare search libraries|Q
Add page thumbnails|I
Fix double clicks on Share|I
Show file size before a download|I
Split the settings page|I
Test sign-in with a slow connection|R
Delete temporary files after an import|I
Read titles from file metadata|I
Fix the badge count on the Dock icon|I
Move background jobs to one schedule|I
Explain the free plan limits|W
Retry a failed upload|I
Fix quotes in exported CSV files|I
Review the upload retry|R
Hide papers without removing them|I
Pin a library to the top|I
Turn off animations when asked|I
Find the cause of the memory growth|Q
Close the memory leak in the reader|I
Show the page count in search|I
Add a health check for workers|I
Fix links in the welcome email|W
Merge duplicate authors|I
Test the reader on a small laptop|R
Select text across two columns|I
Shrink the Docker image|I
Fix the caret in the notes editor|I
Set a time limit on imports|I
Record why an import failed|I
List browsers people still use|Q
Drop the last jQuery page|I
Review the author merge|R
Remember the zoom level|I
Fix wrong dates in the library list|I
Add a sitemap|I
Speed up the test suite|I
Replace the icon font|I
Fix the order of shared libraries|I
Check backups can be restored|R
Move secrets out of the config file|I
Write the contributor guide|W
Set up error alerts|I
Upgrade the database driver|I
Fix the count of unread papers|I
Create the first project outline|Q`;

const FILE_HEADS: Record<string, string> = {
  'architecture.md': '# Architecture\n\nThree parts: the web app, the API and the import worker.\n\n## The web app\nReact, with one route for each paper. Pages load as you scroll.\n\n## The API\nReads and writes libraries. It never parses a PDF itself.',
  'import-api.yaml': "openapi: 3.1.0\ninfo:\n  title: Import API\n  version: 1.4.0\npaths:\n  /imports:\n    post:\n      summary: Upload a paper\n      responses:\n        '202':\n          description: Accepted",
  'import-queue-plan.md': '# Import queue plan\n\nUploads return at once with an import ID. A worker reads the paper in the background.\n\n## What the worker does\nIt takes one paper at a time.',
  'node-24-changes.md': '# Node 24 changes\n\n- Certificates need 2048 bits\n- The test runner is stricter\n- Two packages need a new major version\n\n## Mail server\nIts key is 1024 bits.',
  'highlight-mismatches.md': '# Highlight mismatches\n\nThree of a hundred highlights no longer find their place after a new upload.\n\n1. A quote that crosses a page\n2. A footnote that moved',
  'glossary.md': '# Glossary\n\nLibrary: papers you or your team keep together.\n\nPaper: one PDF, with its notes.\n\nHighlight: marked text in a paper.',
  'release-checklist.md': '# Release checklist\n\n- [x] Full test suite\n- [x] Load test\n- [ ] Release notes\n- [ ] Tell support\n- [ ] Watch errors for an hour',
  'coupon-cases.csv': 'code,ends,zone,valid\nWINTER20,12-24,Tokyo,yes\nSPRING10,03-31,UTC,yes\nOLD5,11-30,Berlin,no\nGIFT25,12-31,Tokyo,yes',
  'support-themes.csv': 'theme,tickets\nlost place,41\nslow import,33\nsharing,18\nexport,12',
  'reading-time.ts': 'export function readingTime(\n  words: number,\n  pace = 230,\n) {\n  return Math.ceil(\n    words / pace,\n  );\n}',
  'interview-notes.md': '# Interview notes\n\nEleven people, 40 minutes each.\n\n“I scroll back to look at the figure, then I can’t find where I was.”',
  'trash-costs.md': '# What the trash costs\n\nDeleted libraries take 1.2 TB. Most of it is from the last 30 days.\n\nKeeping them for a year would cost four times as much.',
  'retention-policy.md': '# Retention policy\n\nA deleted library stays in the trash for 30 days. After that it is gone for good.',
  'onboarding-text.md': '# Onboarding text\n\nAdd your first paper. Drop a PDF anywhere in the window.\n\nInvite someone to read with you.',
  'privacy-notes.md': '# Privacy notes\n\nPapers are private until you share them. Search runs on your own library only.',
  'browser-support.md': '# Browser support\n\nThe last two versions of each browser, and Safari 17 or later.',
  'sync-after-wake.md': '# Sync after a wake\n\nThe connection closes when the laptop sleeps, and nothing opens it again.',
  'contrast-report.md': '# Contrast report\n\nTwo greys in the dark theme are too light on hover. Everything else passes.',
  'voiceover-notes.md': '# VoiceOver notes\n\nPage numbers are read twice. Highlights have no label.',
  'shortcuts.md': '# Shortcuts\n\nJ and K go to the next and the last page. H marks the selected text.',
  'unused-indexes.txt': 'papers_by_title_old\npapers_by_upload_day\ntags_by_colour\nnotes_by_length',
  'questions.md': '# Questions\n\n1. Where do you read papers?\n2. How do you find your place again?\n3. What do you do with a figure?',
  'notes.md': '# Notes\n\nTaken at 1440 by 900 with the sample library.',
  'plan.md': '# Plan\n\nThree papers, three devices, 48 people.',
  'meeting-notes.md': '# Meeting notes\n\nShip search on its own. Node 24 follows on Friday.',
  'decision-on-how-long-deleted-libraries-stay-in-the-trash.md': '# How long to keep deleted libraries\n\nThirty days, as today.',
  'summary.md': '# Summary\n\nPeople on phones go back twice as often. Opening at the last page saves them fifteen seconds.',
};

function textOf(name: string): string {
  const head = FILE_HEADS[name];
  if (head !== undefined) return head;
  if (name.endsWith('.csv')) return 'id,device,minutes\n1,phone,34\n2,tablet,29\n3,laptop,31\n4,phone,38';
  if (name.endsWith('.json')) return '{\n  "papers": 200,\n  "p50": 4.1,\n  "p95": 9.8,\n  "failed": 0\n}';
  if (name.endsWith('.bib')) return '@article{small2026,\n  title = {Reading on\n    small screens},\n  year = {2026}\n}';
  if (name.endsWith('.png')) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="currentColor"/></svg>';
  }
  return `# ${name.replace(/\.\w+$/, '').replaceAll('-', ' ')}\n`;
}

const node = (name: string, size: number, daysAgo = 0): FixtureFolderNode => ({
  name,
  size,
  updatedAt: ago(daysAgo === 0 ? 2 * HOUR : daysAgo * DAY),
});
const folder = (name: string, daysAgo: number, children: FixtureFolderNode[]): FixtureFolderNode => ({
  name,
  updatedAt: ago(daysAgo === 0 ? 2 * HOUR : daysAgo * DAY),
  children,
});

function researchFolder(): FixtureFolderNode[] {
  return [
    folder('figures', 0, [
      node('reading-speed.png', 84 * KB),
      node('time-to-resume.png', 61 * KB),
      node('tap-heatmap.png', 212 * KB),
      node('study-setup.png', 48 * KB, 3),
      node('phone-two-columns.png', 330 * KB, 3),
      node('tablet-two-columns.png', 402 * KB, 3),
      node('returns-per-page.png', 58 * KB, 4),
      node('answers-by-device.png', 77 * KB, 4),
      node('before-and-after.png', 290 * KB, 5),
    ]),
    folder('survey', 3, [
      folder('phones', 3, [
        folder('screenshots', 3, [
          node('small-1.png', 180 * KB, 3),
          node('small-2.png', 176 * KB, 3),
          node('large-1.png', 201 * KB, 3),
          node('large-2.png', 198 * KB, 3),
        ]),
      ]),
      node('answers.csv', 19 * KB, 3),
      node('questions.md', 3 * KB, 6),
    ]),
    node('reading-on-small-screens.pdf', Math.round(2.4 * MB)),
    node('interview-notes.md', 14 * KB),
    node('two-columns-or-one.pdf', Math.round(1.1 * MB), 3),
    node('how-people-skim-figures.pdf', 3 * MB, 4),
    node('participants.csv', 5 * KB, 4),
    node('summary.md', 4 * KB, 4),
    node('sources.bib', 22 * KB, 5),
    node('sessions.zip', 48 * MB, 6),
    node('plan.md', 2 * KB, 12),
  ];
}

function screensFolder(): FixtureFolderNode[] {
  return [
    node('library.png', 310 * KB, 2),
    node('reader.png', 288 * KB, 2),
    node('reader-dark.png', 291 * KB, 2),
    node('checkout.png', 244 * KB, 2),
    node('shared.png', 270 * KB, 3),
    node('plans.png', 233 * KB, 3),
    node('phone-library.png', 190 * KB, 3),
    node('phone-reader.png', 187 * KB, 3),
    node('export-dialog.png', 120 * KB, 4),
    node('search-empty.png', 96 * KB, 4),
    node('compare.png', 305 * KB, 5),
    node('notes.md', 2 * KB, 5),
  ];
}

const LINK_URLS: Record<string, string> = {
  'CI dashboard': 'https://ci.example.com',
  'Component library': 'https://design.example.com',
  'Status page': 'https://status.example.com',
  'Import errors': 'https://logs.example.com',
};

const FILES: readonly (readonly [name: string, kind: AppProjectFileKind, size: number, daysAgo: number])[] = [
  ['research', 'folder', 0, 0],
  ['screens', 'folder', 0, 2],
  ['old-exports', 'folder', 0, 9],
  ['architecture.md', 'file', 12 * KB, 0],
  ['library-redesign.png', 'file', 346 * KB, 0],
  ['CI dashboard', 'link', 0, 0],
  ['import-api.yaml', 'file', 31 * KB, 1],
  ['queue-diagram.png', 'file', 92 * KB, 1],
  ['error-rates.png', 'file', 64 * KB, 2],
  ['team-pricing.pdf', 'file', 640 * KB, 2],
  ['Component library', 'link', 0, 3],
  ['glossary.md', 'text', 3 * KB, 3],
  ['release-checklist.md', 'text', 2 * KB, 4],
  ['support-themes.csv', 'file', 9 * KB, 4],
  ['reading-time.ts', 'file', 4 * KB, 4],
  ['references.bib', 'file', 18 * KB, 5],
  ['sample-paper.pdf', 'file', Math.round(1.8 * MB), 5],
  ['right-to-left-sample.pdf', 'file', Math.round(2.2 * MB), 5],
  ['Status page', 'link', 0, 6],
  ['Import errors', 'link', 0, 6],
  ['retention-policy.md', 'file', 5 * KB, 6],
  ['onboarding-text.md', 'file', 6 * KB, 7],
  ['app-icon.png', 'file', 28 * KB, 7],
  ['screenshot-2026-12-16-library-with-long-titles.png', 'file', 355 * KB, 8],
  ['load-test.json', 'file', 41 * KB, 8],
  ['privacy-notes.md', 'file', 3 * KB, 12],
  ['browser-support.md', 'file', 2 * KB, 13],
];

const OUTPUTS: readonly (readonly [name: string, size: number, daysAgo: number])[] = [
  ['import-queue-plan.md', 6 * KB, 0],
  ['checkout-before-after.png', 268 * KB, 0],
  ['node-24-changes.md', 4 * KB, 0],
  ['search-timings.png', 57 * KB, 0],
  ['import-flow.png', 71 * KB, 0],
  ['coupon-cases.csv', 3 * KB, 0],
  ['highlight-mismatches.md', 5 * KB, 0],
  ['trash-costs.md', 4 * KB, 1],
  ['hero-images.png', 377 * KB, 1],
  ['unused-indexes.txt', 1 * KB, 1],
  ['sync-after-wake.md', 4 * KB, 2],
  ['contrast-report.md', 7 * KB, 2],
  ['voiceover-notes.md', 6 * KB, 3],
  ['export-samples.zip', 820 * KB, 3],
  ['shortcuts.md', 2 * KB, 4],
];

function whenOf(daysAgo: number): string {
  return ago(daysAgo === 0 ? 2 * HOUR : daysAgo * DAY);
}

function atlasFiles(folders: Record<string, FixtureFolderNode[]>): AppProjectFile[] {
  return FILES.map(([name, kind, size, daysAgo], index): AppProjectFile => {
    const id = `f${index + 1}`;
    const base = { id, kind, name, createdAt: whenOf(daysAgo), updatedAt: whenOf(daysAgo) };
    if (kind === 'link') return { ...base, path: LINK_URLS[name] ?? 'https://example.com' };
    if (kind === 'folder') {
      const path = `${HOME}/Documents/atlas/${name}`;
      const children = folders[id];
      return children === undefined
        ? { ...base, path, missing: true }
        : { ...base, path, childCount: children.length };
    }
    if (kind === 'text') {
      return { ...base, path: `files/${name}`, content: textOf(name), size, mimeType: mimeTypeOf(name) };
    }
    return { ...base, path: `${HOME}/Documents/atlas/${name}`, size, mimeType: mimeTypeOf(name) };
  });
}

function atlasOutputs(): AppProjectOutput[] {
  return OUTPUTS.map(([name, size, daysAgo], index) => ({
    id: `o${index + 1}`,
    name,
    path: name,
    size,
    mimeType: mimeTypeOf(name),
    updatedAt: whenOf(daysAgo),
  }));
}

const PIN_NOTES = ['The plan to move PDF import to a queue', 'Checkout before and after the redesign', 'What changes with Node 24'];

/** Three threads pinned one result each. */
function atlasPins(
  outputs: readonly AppProjectOutput[],
  outputsDir: string,
  threads: readonly { readonly id: string }[],
): AppProjectPin[] {
  return outputs.slice(0, PIN_NOTES.length).map((output, index) => ({
    id: `p${index + 1}`,
    name: output.name,
    path: `${outputsDir}/${output.path}`,
    kind: 'file',
    note: PIN_NOTES[index],
    threadId: threads[index]?.id ?? 'main',
    pinnedAt: output.updatedAt,
    size: output.size,
    mimeType: output.mimeType,
  }));
}

const MEMORY_CONTENT: Record<string, string> = {
  'MEMORY.md': `Atlas Reader is a web app for reading and sharing papers.

- The iPad app uses the same API and the same payment mock.
- CI runs in UTC. Dates that people see use the store’s time zone.
- Search and Node 24 are released separately, search first.
- Ask before changing anything under billing/.

Other notes
- ci-quirks.md: what fails on CI but not locally
- deploy-notes.md: the order of a deploy, and how to undo one`,
  'ci-quirks.md': `Tests that pass locally can fail on CI because of the time zone.

- CI runs in UTC. Set TZ=UTC to see the same failures locally.
- The payment mock is test/mocks/payment.ts. Add a second mock instead of changing it.
- A full run takes 11 minutes. Run one suite with pnpm test checkout.`,
  'deploy-notes.md': `Deploy the workers before the web app.

- Database changes go out first, on their own.
- The first deploy with the search index takes about two minutes longer.
- To undo a deploy, release the previous tag again.`,
};

function threadLine(
  id: string,
  line: string,
  status: AppProjectThread['status'],
  minutesAgo?: number,
): AppProjectThread {
  const [title = '', roleKey = 'I', third, fourth] = line.split('|');
  const role = ROLE_OF[roleKey as RoleKey];
  const minutes = minutesAgo ?? Number(third ?? 60);
  const summary = minutesAgo === undefined ? fourth : third;
  const updatedAt = ago(minutes * MINUTE);
  const finished = status === 'idle' || status === 'done';
  return projectThreadFixture({
    id,
    title,
    role: role.id,
    roleName: role.name,
    readOnly: roleKey === 'R' || roleKey === 'Q' ? true : undefined,
    status,
    lastSummary: finished ? (summary ?? 'This is finished, and the change is on its own branch.') : undefined,
    wrapUp:
      finished && summary !== undefined ? { recap: summary, updatedAt } : undefined,
    lastTurn: finished ? { outcome: 'completed', at: updatedAt } : undefined,
    createdAt: ago(minutes * MINUTE + 3 * HOUR),
    updatedAt,
  });
}

const steps = (...items: [string, 'pending' | 'in_progress' | 'completed'][]) =>
  items.map(([content, status]) => ({ content, status }));

function doneMinutes(index: number): number {
  if (index < 3) return (index + 1) * 60;
  const place = index - 3;
  if (place < 12) return (4 + place) * 60;
  if (place < 60) return (1 + Math.floor(place / 9)) * 24 * 60;
  return (7 + Math.floor((place - 60) / 4)) * 24 * 60;
}

function atlasThreads(): AppProjectThread[] {
  const browser = (browserId: string, url: string, activity: string) => ({
    browserId,
    url,
    activity,
    control: 'thread' as const,
  });
  const patches: Record<string, Partial<AppProjectThread>> = {
    w1: { browser: browser('b2', 'http://localhost:3001/read/small-screens?page=14', 'Scrolling') },
    w5: { status: 'queued', waitReason: { kind: 'disk', neededBytes: Math.round(1.6 * GB) } },
    w6: { browser: browser('b3', 'http://localhost:3004/read/small-screens', 'Pressing keys') },
    w8: { status: 'queued', waitReason: { kind: 'usage_limit', resumeAt: '2026-12-24T14:00:00.000Z' } },
    w10: { status: 'queued', waitReason: { kind: 'slot' } },
    w11: { status: 'queued', waitReason: { kind: 'worktree', step: 'setup' } },
    w12: { browser: browser('b4', 'http://localhost:3007/library', 'Capturing the page') },
    i9: { readOnlyViolation: { files: ['export/format.ts'], at: ago(HOUR) } },
    i14: {
      status: 'stopped',
      lastSummary: undefined,
      lastTurn: { outcome: 'stopped', by: 'user', stepIndex: 3, stepCount: 5, at: ago(2 * HOUR) },
    },
    i22: {
      status: 'failed',
      lastSummary: undefined,
      lastTurn: { outcome: 'failed', reason: 'The model service returned an error (503).', at: ago(6 * HOUR) },
    },
  };
  for (const [id, minutes] of [['i16', 180], ['i18', 240], ['i21', 300]] as const) {
    patches[id] = {
      status: 'interrupted',
      lastSummary: undefined,
      lastTurn: { outcome: 'interrupted', by: 'app', at: ago(minutes * MINUTE) },
    };
  }

  const waiting = (id: string, line: string, note: string): AppProjectThread => ({
    ...threadLine(id, line, 'waiting_on_you'),
    statusNote: note,
    lastTurn: undefined,
  });
  const threads: AppProjectThread[] = [
    waiting(
      'node',
      'Upgrade to Node 24|I|4',
      'Node 24 refuses the mail server’s certificate because its key is only 1024 bits. How should I handle it?',
    ),
    waiting(
      'keep',
      'Decide how long deleted libraries stay|Q|12',
      'Deleted libraries stay on disk forever today. How long should we keep them?',
    ),
    waiting(
      'picker',
      'Replace the date picker in exports|I|26',
      'The old picker can’t be used with a keyboard. Which one should replace it?',
    ),
    {
      ...threadLine('tests', 'Fix checkout tests|I|1', 'working'),
      brief: 'Find why the checkout suite fails on CI but passes locally. Fix the cause without loosening any assertion.',
      turnProgress: steps(
        ['Reproduce the CI failure', 'completed'],
        ['Fix the coupon end date', 'completed'],
        ['Running the test suite', 'in_progress'],
        ['Check three time zones', 'pending'],
        ['Open a pull request', 'pending'],
      ),
      browser: browser('b1', 'http://localhost:3000/checkout', 'Clicking “Apply”'),
    },
    {
      ...threadLine('queue', 'Move PDF import to a queue|I|2', 'working'),
      brief: 'Take PDF parsing out of the request and run it in a background queue.',
      turnProgress: steps(
        ['Plan the queue', 'completed'],
        ['Writing the import worker', 'in_progress'],
        ['Add a status endpoint', 'pending'],
        ['Load test with 200 papers', 'pending'],
      ),
    },
    ...WORKING_LINES.split('\n').map((line, index) => threadLine(`w${index + 1}`, line, 'working')),
    threadLine(
      'search',
      'Faster library search|I|5|Library search now uses an index on title and author. A library of 10,000 papers takes 45 ms, down from 900 ms. The change is on search-index, ready to review.',
      'idle',
    ),
    threadLine(
      'docs',
      'Write the import API docs|W|6|The first draft covers uploads and errors. I’ve left a gap for the status endpoint until the queue is in.',
      'idle',
    ),
    ...IDLE_LINES.split('\n').map((line, index) => threadLine(`i${index + 1}`, line, 'idle')),
    ...DONE_LINES.split('\n').map((line, index) =>
      threadLine(`d${index + 1}`, line, 'done', doneMinutes(index)),
    ),
  ];
  return threads.map((thread) => ({ ...thread, ...patches[thread.id] }));
}

type WorktreeLine = [threadId: string, name: string, gb: number, patch?: Partial<AppProjectWorktree>];

function atlasWorktrees(threads: readonly AppProjectThread[]): AppProjectWorktree[] {
  const kept = (worktree: string, uncommittedFiles: string[], unmergedCommits: number): Partial<AppProjectWorktree> => ({
    state: 'kept',
    keptReason: uncommittedFiles.length > 0 ? 'uncommitted' : 'unmerged',
    releasedAt: ago(4 * HOUR),
    loss: {
      worktreeId: `wt-${worktree.replace('-', '')}`,
      checked: true,
      uncommittedFiles,
      unmergedCommits,
      mergeInProgress: false,
      submoduleWork: false,
      inUse: false,
    },
  });
  const inUse: WorktreeLine[] = (
    [
      ['queue', '1224-b2c4', 2.1],
      ['node', '1224-14e9', 1.9],
      ['tests', '1224-a7f3', 1.6],
      ['w1', '1224-f210', 1.5],
      ['w2', '1224-86bd', 1.5],
      ['w6', '1224-3c07', 1.5],
      ['w7', '1224-e95a', 1.4],
      ['w9', '1224-7d12', 1.4],
      ['search', '1224-40fb', 1.4],
      ['i1', '1224-aa38', 1.3],
      ['i2', '1224-582c', 1.3],
      ['i4', '1224-c4e6', 1.3],
      ['i6', '1224-1b7f', 1.3],
      ['i10', '1224-906d', 1.2],
      ['i12', '1224-d3a5', 1.2],
      ['i15', '1224-6e41', 1.2],
      ['i17', '1224-f8b0', 1.2],
      ['i19', '1224-29cc', 1.1],
      ['i20', '1224-b61d', 1.1],
    ] as const
  ).map(([threadId, name, gb]) => [threadId, name, gb]);
  const lines: WorktreeLine[] = [
    ['i13', '1224-c81e', 0, { state: 'attention', attention: 'missing' }],
    [
      'w4',
      '1224-2b90',
      0.9,
      {
        setup: {
          status: 'failed',
          scriptSha256: fakeSha256(SETUP_APPROVED),
          exitCode: 1,
          outputTail: 'createdb: error: database "atlas_test" already exists',
          at: ago(6 * MINUTE),
        },
      },
    ],
    [
      'd5',
      '1223-e4d2',
      1.7,
      kept('1223-e4d2', ['import/bibtex.ts', 'import/bibtex.spec.ts', 'import/index.ts', 'fixtures/references.bib', '.env'], 0),
    ],
    ['d8', '1223-71aa', 1.3, kept('1223-71aa', ['reader/figure.tsx', 'notes/figure-sizes.md'], 0)],
    ['d1', '1224-0f3c', 1.4, kept('1224-0f3c', [], 3)],
    ['d2', '1224-9d57', 1.3, kept('1224-9d57', [], 5)],
    ['d3', '1224-5ab1', 1.2, kept('1224-5ab1', [], 1)],
    ['d4', '1224-d06e', 1.1, kept('1224-d06e', [], 2)],
    ['w11', '1224-63f8', 0.4, { state: 'preparing' }],
    ...inUse,
  ];
  const titleOf = (id: string) => threads.find((thread) => thread.id === id)?.title;
  const items = lines.map(([threadId, name, gb, patch = {}]) => {
    const released = patch.state === 'kept';
    return projectWorktreeFixture({
      name,
      sizeBytes: Math.round(gb * GB),
      ...(released
        ? { lastThreadId: threadId, lastThreadTitle: titleOf(threadId) }
        : { sessionId: PROJECT_FIXTURE_SESSION_ID, threadId, threadTitle: titleOf(threadId) }),
      ...patch,
    });
  });
  const spares = (
    [
      ['d7', '1217-0a11', 1.7, 0],
      ['d9', '1217-1b22', 1.6, 1],
      ['d10', '1217-2c33', 1.6, 1],
      ['d11', '1217-3d44', 1.6, 2],
      ['d13', '1217-4e55', 1.5, 3],
    ] as const
  ).map(([threadId, name, gb, releasedDaysAgo]) =>
    projectWorktreeFixture({
      name,
      branch: undefined,
      state: 'spare',
      sizeBytes: Math.round(gb * GB),
      lastThreadId: threadId,
      lastThreadTitle: titleOf(threadId),
      releasedAt: ago(releasedDaysAgo * DAY + HOUR),
    }),
  );
  return [...items, ...spares];
}

function withWorkspaces(
  threads: readonly AppProjectThread[],
  worktrees: readonly AppProjectWorktree[],
  mainPath: string,
): AppProjectThread[] {
  return threads.map((thread): AppProjectThread => {
    const worktree = worktrees.find(
      (item) => item.state !== 'spare' && (item.threadId ?? item.lastThreadId) === thread.id,
    );
    if (worktree === undefined) return { ...thread, workspace: { kind: 'main', path: mainPath } };
    return {
      ...thread,
      workspace: {
        kind: 'worktree',
        worktreeId: worktree.id,
        path: worktree.path,
        branch: worktree.branch,
        baseRef: worktree.baseRef,
        baseCommit: worktree.baseCommit,
        link:
          worktree.attention === 'missing' ? 'missing' : worktree.state === 'kept' ? 'released' : 'attached',
      },
    };
  });
}

const TOP_USAGE: Record<string, number> = {
  queue: 6.42,
  tests: 5.71,
  node: 5.18,
  search: 4.63,
  i4: 4.12,
  w7: 3.84,
  d2: 3.47,
  w3: 3.16,
  docs: 2.68,
  keep: 2.35,
};

function usageOfTokens(tokens: number, turns: number): AppThreadUsage {
  const input = Math.round(tokens * 0.0617);
  const output = Math.round(tokens * 0.0143);
  const cacheCreation = Math.round(tokens * 0.0586);
  return threadUsageFixture({
    input,
    output,
    cacheCreation,
    cacheRead: tokens - input - output - cacheCreation,
    turns,
  });
}

export function sumThreadUsage(list: readonly AppThreadUsage[]): AppThreadUsage {
  const total = threadUsageFixture();
  for (const usage of list) {
    total.input += usage.input;
    total.output += usage.output;
    total.cacheRead += usage.cacheRead;
    total.cacheCreation += usage.cacheCreation;
    total.turns += usage.turns;
  }
  return total;
}

export function projectUsageOf(
  sessionId: string,
  threads: readonly AppProjectThread[],
  coordinator: AppThreadUsage,
  filesMade: number,
): AppProjectUsage {
  const rows = threads.map((thread) => ({
    sessionId,
    threadId: thread.id,
    title: thread.title,
    role: thread.role,
    status: thread.status,
    usage: thread.usage ?? threadUsageFixture(),
  }));
  const roleIds = [...new Set(rows.map((row) => row.role ?? null))];
  return {
    threadsDone: threads.filter((thread) => thread.status === 'done').length,
    filesMade,
    total: sumThreadUsage([coordinator, ...rows.map((row) => row.usage)]),
    coordinator,
    threads: rows,
    roles: roleIds.map((role) => {
      const own = rows.filter((row) => (row.role ?? null) === role);
      return { role, threads: own.length, usage: sumThreadUsage(own.map((row) => row.usage)) };
    }),
  };
}

const SETUP_APPROVED = `#!/bin/sh
set -e

npm ci
cp "$KIMI_MAIN_PATH/.env" .env

# Test database
createdb atlas_test
npm run db:migrate`;

const SETUP_CHANGED = `#!/bin/sh
set -e

npm ci --prefer-offline
npx playwright install chromium
cp "$KIMI_MAIN_PATH/.env" .env

# Test database
DB="atlas_test_$(basename "$PWD")"
createdb "$DB"
DATABASE_URL="postgres:///$DB" npm run db:migrate`;

const CLEANUP = `#!/bin/sh
set -e

dropdb --if-exists "atlas_test_$(basename "$PWD")"
rm -rf .cache coverage`;

function atlasScripts(rootDir: string): AppProjectScriptState[] {
  return [
    {
      kind: 'setup',
      content: SETUP_CHANGED,
      sha256: fakeSha256(SETUP_CHANGED),
      approvedSha256: fakeSha256(SETUP_APPROVED),
      approvedAt: ago(6 * DAY),
      approvedContent: SETUP_APPROVED,
      status: 'needs_review',
      path: `${rootDir}/setup.sh`,
      changedAt: ago(HOUR),
      changedBy: { threadId: 'tests', title: 'Fix checkout tests' },
    },
    {
      kind: 'cleanup',
      content: CLEANUP,
      sha256: fakeSha256(CLEANUP),
      approvedSha256: fakeSha256(CLEANUP),
      approvedAt: ago(6 * DAY),
      approvedContent: CLEANUP,
      status: 'approved',
      path: `${rootDir}/cleanup.sh`,
    },
  ];
}

export function atlasProjectFixture(): ProjectFixture {
  const base = projectDetailFixture({ id: PROJECT_FIXTURE_ID });
  const workspacePath = `${HOME}/Developer/atlas-reader`;
  const folders = { f1: researchFolder(), f2: screensFolder() };
  const files = atlasFiles(folders);
  const outputs = atlasOutputs();
  const listed = atlasThreads();
  const pins = atlasPins(outputs, base.paths.outputsDir, listed);
  const items = atlasWorktrees(listed);
  const threads = withWorkspaces(listed, items, workspacePath).map((thread, index): AppProjectThread => {
    const millions = TOP_USAGE[thread.id] ?? 0.21 + ((index * 7919 + 131) % 173) / 100;
    return { ...thread, usage: usageOfTokens(Math.round(millions * 1e6), 1 + (index % 7)) };
  });
  const threadTokens = threads.reduce((sum, thread) => {
    const usage = thread.usage ?? threadUsageFixture();
    return sum + usage.input + usage.output + usage.cacheRead + usage.cacheCreation;
  }, 0);
  const memoryContent = { ...MEMORY_CONTENT };
  const settings = { mode: 'coordinator' as const, reuse: true, maxSpares: 5, spareTtlDays: 7 };
  const detail = projectDetailFixture({
    ...base,
    name: 'Atlas Reader',
    description: 'A fast, calm place to read, mark up and share research papers.',
    icon: 'file-text',
    color: 'indigo',
    workspacePath,
    coordinatorSessionId: PROJECT_FIXTURE_SESSION_ID,
    coordinatorModels: modelsOfShortForm('kimi-k2.5', 'high'),
    coordinatorModel: 'kimi-k2.5',
    coordinatorThinking: 'high',
    defaultThreadModels: modelsOfShortForm('kimi-k2.5', 'medium'),
    defaultThreadModel: 'kimi-k2.5',
    defaultThreadThinking: 'medium',
    continueAfterLimitReset: true,
    authorizedPaths: [`${HOME}/Developer/atlas-design`, `${HOME}/Documents/pdf-samples`],
    notifications: { enabled: true, coordinator: true, threads: 'needs_you' },
    worktree: settings,
    threadCounts: projectThreadCountsOf(threads),
    lastActivityAt: ago(MINUTE),
    recentFinishes: recentFinishesOf(threads),
    files,
    outputs,
    pins,
    roles: defaultProjectRolesFixture(),
    instructions:
      'Use strict TypeScript, and add a test with every change.\nKeep pull requests under 400 lines. Never edit a migration that has shipped.',
    memory: Object.entries(memoryContent).map(([file, content], index) => ({
      file,
      isIndex: file === 'MEMORY.md',
      size: content.length,
      updatedAt: whenOf(index === 2 ? 6 : 0),
    })),
    updatedAt: ago(MINUTE),
  });
  const mainFolderUsers = ['docs', 'i7', 'i23'].flatMap((id) => {
    const thread = threads.find((item) => item.id === id);
    return thread === undefined ? [] : [{ threadId: id, title: thread.title }];
  });
  return {
    detail,
    sessionId: PROJECT_FIXTURE_SESSION_ID,
    threads,
    mainFolderUsers,
    pendingMessages: [
      {
        id: 'pm-queue-1',
        from: 'main',
        fromLabel: 'Coordinator',
        to: 'queue',
        targetLabel: 'Move PDF import to a queue',
        summary: 'Rebase before the pull request',
        content: 'Node 24 lands on Friday. Rebase on `main` before you open a pull request.',
        delivery: 'turn',
        recipients: ['node', 'tests', 'queue', 'w1', 'w2', 'w4', 'w6', 'w7', 'w9', 'w11', 'search', 'i1'],
        createdAt: ago(8 * MINUTE),
      },
    ],
    memoryContent,
    folders,
    fileContent: Object.fromEntries(
      [...files, ...outputs, ...pins.map((pin) => ({ id: `pin:${pin.id}`, name: pin.name }))].map((file) => [file.id, textOf(file.name)]),
    ),
    usage: projectUsageOf(
      PROJECT_FIXTURE_SESSION_ID,
      threads,
      usageOfTokens(Math.round(threadTokens * 0.087), 38),
      outputs.length,
    ),
    worktrees: {
      repo: { isRepo: true, repoRoot: workspacePath, headBranch: 'main', dirtyFiles: 0 },
      settings,
      defaultDir: `${HOME}/.kimi-code/worktrees/atlas-reader`,
      items,
      freeBytes: Math.round(6.2 * GB),
      lowDisk: true,
      waitingThreads: threads.filter((thread) => thread.waitReason?.kind === 'disk').length,
      readyToMerge: 4,
      capabilities: ['scripts', 'reuse', 'merge', 'space'],
    },
    conflicts: { d2: ['reader/theme.css', 'reader/toolbar.tsx'] },
    mergeLogs: {
      d1: [
        { sha: '8c1f0aa', subject: 'Allow 60 searches a minute per user' },
        { sha: 'b72e914', subject: 'Answer 429 with a retry time' },
        { sha: '41d09c3', subject: 'Test the limit with two users' },
      ],
    },
    scripts: atlasScripts(detail.paths.rootDir),
    tools: projectToolsFixture(),
  };
}

export function emptyProjectFixture(overrides: Partial<AppProjectDetail> = {}): ProjectFixture {
  const detail = projectDetailFixture({ roles: defaultProjectRolesFixture(), ...overrides });
  const sessionId = detail.coordinatorSessionId ?? `session_${detail.id}`;
  return {
    detail,
    sessionId,
    threads: [],
    mainFolderUsers: [],
    pendingMessages: [],
    memoryContent: {},
    folders: {},
    fileContent: {},
    usage: projectUsageOf(sessionId, [], threadUsageFixture(), 0),
    worktrees: {
      repo: { isRepo: true, repoRoot: detail.workspacePath, headBranch: 'main', dirtyFiles: 0 },
      settings: detail.worktree ?? { mode: 'coordinator', reuse: true, maxSpares: 5, spareTtlDays: 7 },
      items: [],
      freeBytes: 210 * GB,
      lowDisk: false,
      waitingThreads: 0,
      readyToMerge: 0,
      capabilities: ['scripts', 'reuse', 'merge', 'space'],
    },
    conflicts: {},
    mergeLogs: {},
    scripts: (['setup', 'cleanup'] as const).map((kind) => ({
      kind,
      content: '',
      status: 'none' as const,
      path: `${detail.paths.rootDir}/${kind}.sh`,
    })),
    tools: projectToolsFixture(),
  };
}

function websiteProjectFixture(): ProjectFixture {
  const fixture = emptyProjectFixture({
    id: 'web',
    name: 'Website refresh',
    workspacePath: `${HOME}/Developer/atlas-web`,
  });
  const main = { kind: 'main' as const, path: `${HOME}/Developer/atlas-web` };
  const threads = [
    { ...threadLine('img', 'Shrink the hero images|I|60|The hero images are 84% smaller, and load after the text.', 'idle'), workspace: main },
    {
      ...threadLine('font', 'Choose a font for headings|Q|120', 'waiting_on_you'),
      statusNote: 'Which font should the headings use?',
      workspace: main,
    },
  ];
  return {
    ...fixture,
    threads,
    mainFolderUsers: [{ threadId: 'img', title: 'Shrink the hero images' }],
    detail: { ...fixture.detail, threadCounts: projectThreadCountsOf(threads), recentFinishes: recentFinishesOf(threads) },
    usage: projectUsageOf(fixture.sessionId, threads, threadUsageFixture(), 0),
  };
}

export function projectFixtures(): ProjectFixture[] {
  return [
    atlasProjectFixture(),
    websiteProjectFixture(),
    emptyProjectFixture({ id: 'billing', name: 'Billing API v2', workspacePath: `${HOME}/Developer/billing-api` }),
  ];
}
