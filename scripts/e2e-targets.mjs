import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { pullRequestFiles } from './test-infra/select.mjs';

const model = 'scenarios/model/subagents-use-the-model-picked-for-them.spec.ts';
const rules = [
  {
    project: 'tui-regular',
    file: 'scenarios/goal/goal-runs-until-the-agent-completes-it.spec.ts',
    paths: ['apps/kimi-code/src/tui/commands/goal.ts'],
  },
  {
    project: 'tui-dom',
    file: 'scenarios/files/mentioned-file-reaches-the-model.spec.ts',
    paths: [
      'apps/kimi-code/src/tui/components/editor/completion-menu.ts',
      'apps/kimi-code/src/tui/components/editor/custom-editor.ts',
    ],
  },
  { project: 'tui-regular', file: model, paths: ['apps/kimi-code/src/tui/commands/config.ts'] },
  {
    project: 'web',
    file: model,
    paths: [
      'packages/app-components/src/settings/SecondaryModelPicker.vue',
      'packages/app-components/src/settings/SecondaryModelSettings.vue',
    ],
  },
];

// Each rule owns one Linux project/file pair. Two paths can explain the same
// selection, and one scenario can exercise different UIs in different projects.
export function targetCases(files) {
  const changed = new Set(files);
  return rules.flatMap(({ project, file, paths }) => {
    const reasons = paths.filter(path => changed.has(path));
    return reasons.length ? [{ project, file, reasons }] : [];
  });
}

export function targetProblems(catalog) {
  const problems = [];
  const seen = new Set();
  for (const { project, file } of rules) {
    const key = `${project} / ${file}`;
    if (seen.has(key)) problems.push(`Duplicate PR target: ${key}`);
    seen.add(key);
    const planned = catalog.reports.some(report => report.platform === 'linux' && report.projects.includes(project));
    const applicable = catalog.cases.filter(entry => entry.file === file && !Object.hasOwn(entry.platforms, 'linux')
      && entry.projects.some(option => option.project === project && option.runs));
    if (!planned || applicable.length !== 1) problems.push(`Expected one Linux scenario for PR target: ${key}`);
  }
  return problems;
}

export function preview({ head, merge, run }, root = process.cwd()) {
  if (!['true', 'false'].includes(run)) throw new Error('Missing E2E gate decision');
  const checkout = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (checkout !== merge) throw new Error('Unexpected PR checkout');
  const targets = targetCases(pullRequestFiles(head, root));
  const decision = !targets.length ? 'none' : run === 'true' ? 'suite' : 'candidate';
  return { checkout, decision, targets };
}

export function markdown({ decision, targets, checkout, head }) {
  const title = '### PR 定向 E2E 预览';
  if (decision === 'unknown') return `${title} · 证据不足，无法核实本次选测或合并差异。\n`;
  if (decision === 'none') return `${title} · 未命中产品路径。\n`;
  const description = decision === 'suite'
    ? '原套件已选中，以下组合不重复选择。执行情况请核对本次 PR E2E 执行摘要。'
    : '以下组合仅为候选，本次未执行。';
  return [
    title, '', description, '', `PR head \`${head}\`，检出 \`${checkout}\`。`, '',
    ...targets.map(({ project, file, reasons }) => `- Linux · \`${project}\` · \`${file}\` ← ${reasons.map(path => `\`${path}\``).join('、')}`), '',
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { PR_NUMBER, E2E_COMMIT, GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, SUITE_SELECTED, GITHUB_STEP_SUMMARY } = process.env;
  const event = { pr: Number(PR_NUMBER), runId: GITHUB_RUN_ID, attempt: Number(GITHUB_RUN_ATTEMPT), head: E2E_COMMIT, merge: GITHUB_SHA };
  let result;
  try {
    result = preview({ ...event, run: SUITE_SELECTED });
  } catch {
    result = { decision: 'unknown' };
  }
  const record = { ...event, suite: SUITE_SELECTED, ...result };
  console.log('E2E_TARGETS_V1', JSON.stringify(record));
  appendFileSync(GITHUB_STEP_SUMMARY, markdown(record));
}
