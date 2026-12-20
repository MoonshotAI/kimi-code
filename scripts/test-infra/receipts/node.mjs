import { relative, resolve } from 'node:path';

import { slash, titleId } from './inventory.mjs';
import { classify, openLog } from './record.mjs';

export default async function* reporter(stream) {
  const save = openLog('node');
  const project = process.env.RECEIPT_PROJECT ?? 'scripts';
  const root = process.env.RECEIPT_ROOT ?? process.cwd();
  let errors = 0;
  for await (const { type, data } of stream) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite' && type === 'test:pass') {
      if (data.file && (data.skip || data.todo)) save(() => ({
        project, file: slash(relative(root, resolve(data.file))), tests: [], suiteSkipped: true, finished: Date.now(),
      }));
      continue;
    }
    if (data.details?.error?.failureType === 'subtestsFailed') continue;
    if (!data.file || data.name === data.file) {
      if (type === 'test:fail') {
        errors++;
        if (data.file) save(() => ({
          project, file: slash(relative(root, resolve(data.file))), tests: [], loadErrors: 1, finished: Date.now(),
        }));
      }
      continue;
    }
    save(() => {
      const file = slash(relative(root, resolve(data.file)));
      const status = data.skip || data.todo ? 'skipped' : type === 'test:pass' ? 'passed' : classify('failed', [data.details?.error]);
      return { project, file, tests: [[titleId(data.name), status, data.line ?? 0, data.column ?? 0, 0]], finished: Date.now() };
    });
  }
  save(() => ({ ended: Date.now(), errors }));
  yield '';
}
