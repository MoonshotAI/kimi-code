import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const RECORDS = 'name,note\nExample,"First line, with comma\nSecond ""line"""\n';
const TOTALS = 'name,total\nExample,12.50\n';

scenario(
  'previews CSV files from the conversation in separate reusable tabs without enabling an experiment',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web provide built-in document previews and file tabs.',
    workspace: { 'records.csv': RECORDS, 'totals.csv': TOTALS },
  },
  async ({ product, model, workspace }) => {
    model.script(read('records.csv'), say('Open [records.csv](records.csv) and [totals.csv](totals.csv).'));
    await product.send('Read the records and show links to both CSV files.');
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'records.csv', status: 'done' });
    await product.expectReply('Open');
    expect(model.requests('main')[0]?.texts('user').join('\n'), '读取 CSV 并显示两个文件链接的请求到达模型').toContain('Read the records and show links to both CSV files.');
    expect(model.requests('main')[1]?.texts('tool').join('\n'), '模型读到 CSV 中带逗号的单元格内容').toContain('First line, with comma');

    await product.openFile('records.csv');
    await product.expectFilePreview({ path: 'records.csv', cells: ['Example', 'First line, with comma\nSecond "line"'], tabs: ['records.csv'] });
    await product.openFile('totals.csv');
    await product.expectFilePreview({ path: 'totals.csv', cells: ['12.50'], tabs: ['records.csv', 'totals.csv'] });
    await product.openFile('records.csv');
    await product.expectFilePreview({ path: 'records.csv', cells: ['First line, with comma\nSecond "line"'], tabs: ['records.csv', 'totals.csv'] });

    expect(model.requests('main'), '打开和切换 CSV 预览没有额外请求模型').toHaveLength(2);
    await workspace.expectFile('records.csv', RECORDS);
    await workspace.expectFile('totals.csv', TOTALS);
  },
);
