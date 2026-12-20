import { relative } from 'node:path';

import { slash, titleId } from './inventory.mjs';
import { openLog } from './record.mjs';

export function identity(test, root) {
  const file = slash(relative(root, test.location.file));
  return { project: test.parent.project().name, file, id: titleId(test.title) };
}

export default class PlaywrightReceipt {
  save = openLog('playwright');
  errors = 0;

  onBegin(config, suite) {
    this.root = config.rootDir;
    this.save(() => ({ expected: suite.allTests().map(test => identity(test, this.root)) }));
  }

  onTestEnd(test, result) {
    this.save(() => ({
      ...identity(test, this.root), status: result.status, retry: result.retry, repeat: test.repeatEachIndex,
      finished: Date.now(), duration: result.duration,
    }));
  }

  onError() {
    this.errors++;
  }

  onEnd(result) {
    this.save(() => ({ ended: Date.now(), reason: result.status, errors: this.errors }));
  }
}
